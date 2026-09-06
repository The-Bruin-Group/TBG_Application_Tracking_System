begin;

-- ===========================================================================
-- Move applicants between PNM groups
--
-- Until now the only way to change who sits in a Coffee Chat / Group Showcase
-- group was reset_pnm_groups + generate_pnm_groups, which wipes every group,
-- every host claim, and every review_assignment for the round. That is a very
-- large hammer for "this person showed up in the wrong room" or "she advanced
-- after the draw and has no group at all".
--
-- This migration adds a surgical single-applicant move:
--
--   1. check_group_capacity() now also fires on UPDATE. The trigger was
--      INSERT-only, so an UPDATE of pnm_group_members.group_id silently
--      overfilled the destination. A same-group UPDATE is exempt, otherwise
--      the row would count itself and a group sitting exactly at capacity
--      could never be touched again.
--
--   2. sync_pnm_group_pool() recomputes a group's `pool` from the applicants
--      actually in it. Groups are drawn pure (all freshman or all
--      sophomore_plus), and a cross-pool move would otherwise leave the badge
--      lying about the contents. Called for BOTH sides of a move, so a group
--      that becomes pure again drops back out of 'mixed'.
--
--   3. move_pnm_group_member() performs the move, admin-only, and re-syncs
--      grading claims: hosts of the old group lose their assignment for this
--      applicant, hosts of the new group gain one. A host who has ALREADY
--      SUBMITTED a grade keeps their assignment — dropping it would orphan a
--      real review. The applicant may have no current group, which makes this
--      the "place an ungrouped applicant" path too.
-- ===========================================================================

-- 1. Capacity enforcement on UPDATE as well as INSERT.
create or replace function check_group_capacity() returns trigger
language plpgsql as $$
declare
  cap smallint;
  n   integer;
begin
  -- An update that does not change the group cannot overfill it, and counting
  -- would include the row being updated.
  if tg_op = 'UPDATE' and new.group_id = old.group_id then
    return new;
  end if;

  select capacity into cap from pnm_groups where id = new.group_id;
  select count(*) into n from pnm_group_members where group_id = new.group_id;
  if n >= cap then
    raise exception 'group % is full (capacity %)', new.group_id, cap;
  end if;
  return new;
end;
$$;

drop trigger if exists pnm_group_members_capacity on pnm_group_members;
create trigger pnm_group_members_capacity
  before insert or update on pnm_group_members
  for each row execute function check_group_capacity();

-- 2. Derive a group's pool from its members. Empty groups keep whatever pool
-- they were drawn as: there is nothing to derive from, and the label still
-- tells an admin which pool it was meant to hold.
create or replace function sync_pnm_group_pool(p_group uuid)
returns group_pool
language plpgsql
security definer
set search_path = public
as $$
declare
  v_distinct integer;
  v_pool     group_pool;
begin
  select count(distinct a.pool)
    into v_distinct
  from pnm_group_members m
  join applications a on a.id = m.application_id
  where m.group_id = p_group;

  if v_distinct = 0 then
    select pool into v_pool from pnm_groups where id = p_group;
    return v_pool;
  elsif v_distinct = 1 then
    select a.pool::text::group_pool
      into v_pool
    from pnm_group_members m
    join applications a on a.id = m.application_id
    where m.group_id = p_group
    limit 1;
  else
    v_pool := 'mixed';
  end if;

  update pnm_groups set pool = v_pool where id = p_group;
  return v_pool;
end;
$$;

-- 3. The move itself.
create or replace function move_pnm_group_member(p_application uuid, p_to_group uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_to        pnm_groups%rowtype;
  v_from      uuid;
  v_from_label text;
  v_phase     round_phase;
  v_app_cycle uuid;
  v_app_stage stage;
  v_app_status application_status;
  v_filled    integer;
  v_removed   integer := 0;
  v_created   integer := 0;
  v_to_pool   group_pool;
begin
  if not current_role_is('admin') then
    raise exception 'only admins can move applicants between PNM groups';
  end if;

  select * into v_to from pnm_groups where id = p_to_group;
  if v_to.id is null then
    raise exception 'target group not found';
  end if;

  -- Same window as claiming a group: setup (before the round) and grading
  -- (during it, which is exactly when someone turns up in the wrong room).
  select current_phase into v_phase from cycles where id = v_to.cycle_id;
  if v_phase not in ('setup', 'grading') then
    raise exception 'applicants can only be moved during the setup or grading phases'
      using errcode = 'P0001';
  end if;

  select cycle_id, stage, status
    into v_app_cycle, v_app_stage, v_app_status
  from applications
  where id = p_application;

  if v_app_cycle is null then
    raise exception 'applicant not found';
  end if;
  if v_app_cycle <> v_to.cycle_id then
    raise exception 'applicant belongs to a different cycle';
  end if;
  if v_app_stage <> v_to.stage then
    raise exception 'applicant is not in the % round', v_to.stage
      using errcode = 'P0001';
  end if;
  if v_app_status = 'withdrawn' then
    raise exception 'withdrawn applicants cannot be grouped' using errcode = 'P0001';
  end if;

  select m.group_id, g.label
    into v_from, v_from_label
  from pnm_group_members m
  join pnm_groups g on g.id = m.group_id
  where m.application_id = p_application and m.stage = v_to.stage;

  if v_from = p_to_group then
    return jsonb_build_object(
      'moved', false,
      'from_group_id', v_from,
      'to_group_id', p_to_group,
      'to_group_pool', v_to.pool,
      'assignments_removed', 0,
      'assignments_created', 0
    );
  end if;

  select count(*) into v_filled from pnm_group_members where group_id = p_to_group;
  if v_filled >= v_to.capacity then
    raise exception '% is full (% of % seats taken)', v_to.label, v_filled, v_to.capacity
      using errcode = 'P0001';
  end if;

  if v_from is not null then
    delete from pnm_group_members
    where application_id = p_application and stage = v_to.stage;
  end if;

  insert into pnm_group_members (group_id, stage, application_id)
  values (p_to_group, v_to.stage, p_application);

  -- Retire the old group's grading claims for this applicant. A host who also
  -- hosts the destination keeps theirs, and a host who already submitted a
  -- grade keeps theirs — deleting that assignment would strand a real review.
  if v_from is not null then
    with removed as (
      delete from review_assignments ra
      where ra.application_id = p_application
        and ra.stage = v_to.stage
        and ra.reviewer_id in (
          select member_id from pnm_group_hosts where group_id = v_from
        )
        and ra.reviewer_id not in (
          select member_id from pnm_group_hosts where group_id = p_to_group
        )
        and not exists (
          select 1 from reviews r
          where r.application_id = ra.application_id
            and r.reviewer_id = ra.reviewer_id
            and r.stage = ra.stage
            and r.submitted_at is not null
        )
      returning 1
    )
    select count(*) into v_removed from removed;
  end if;

  with created as (
    insert into review_assignments (application_id, reviewer_id, stage)
    select p_application, h.member_id, v_to.stage
    from pnm_group_hosts h
    where h.group_id = p_to_group
    on conflict do nothing
    returning 1
  )
  select count(*) into v_created from created;

  -- Both sides: the destination may have just become mixed, and the source may
  -- have just become pure again.
  v_to_pool := sync_pnm_group_pool(p_to_group);
  if v_from is not null then
    perform sync_pnm_group_pool(v_from);
  end if;

  insert into application_events (application_id, actor_id, note)
  values (
    p_application,
    auth.uid(),
    case
      when v_from is null then format('Placed in %s (%s)', v_to.label, v_to.stage)
      else format('Moved from %s to %s (%s)', v_from_label, v_to.label, v_to.stage)
    end
  );

  return jsonb_build_object(
    'moved', true,
    'from_group_id', v_from,
    'to_group_id', p_to_group,
    'to_group_pool', v_to_pool,
    'assignments_removed', v_removed,
    'assignments_created', v_created
  );
end;
$$;

grant execute on function move_pnm_group_member(uuid, uuid) to authenticated;
-- sync_pnm_group_pool is an internal helper of the move; callers go through it.
revoke execute on function sync_pnm_group_pool(uuid) from public, anon, authenticated;

commit;
