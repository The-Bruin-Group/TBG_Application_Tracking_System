-- Round-day group repairs: a no-show pool and a two-way swap.
--
-- Two gaps on the Groups page. An applicant who never turned up sat in their
-- group all round, holding a seat and showing up in the host's grading queue,
-- and the only way to pull them out was reset+regenerate, which wipes every
-- host claim for the stage. And Move was one-directional: a full destination
-- was a dead end, even though trading two applicants is always legal.
--
-- Three operations, admin-only through the Worker:
--   remove_pnm_group_member           one applicant out of their group
--   clear_not_checked_in_pnm_members  every no-show out, in one call
--   swap_pnm_group_members            two applicants trade groups
--
-- The no-show pool needs no new state. pnm_group_members is unique on
-- (stage, application_id) and the Groups page already derives its unassigned
-- list as groupable minus grouped, so removal IS the pool; round_attendance
-- (a row means they arrived -- presence is the only state) decides who goes.
--
-- The review_assignments reconciliation move already did -- hosts of the old
-- group lose the assignment, hosts of the new one gain it, a host who is a host
-- of both keeps theirs, and a host who ALREADY SUBMITTED always keeps theirs --
-- is lifted into reconcile_pnm_group_assignments and shared by all four
-- callers. Hand-copying those guards three more times is how a submitted grade
-- eventually gets orphaned.
--
-- The bulk clear is one call with its loop inside the database rather than a
-- call per applicant: the same Workers subrequest ceiling that moved the
-- pairwise tools into SQL in migration 20260911170000.
--
-- SECURITY INVOKER cores, revoked from every role including service_role, with
-- SECURITY DEFINER *_for_actor entry points the Worker calls with the service
-- key after checking the actor is an admin -- the shape claims and moves use.
--
-- db/schema.sql carries the same definitions.

begin;

-- ---------------------------------------------------------------------------
-- Shared grading-assignment reconciliation
-- ---------------------------------------------------------------------------

-- Hand one applicant's grading assignments from one group's hosts to another's.
-- Either side may be null: a null p_from_group is a placement (nothing to
-- clear) and a null p_to_group is a removal (nothing to create), which is why
-- move, remove, swap and the bulk clear can all share it.
--
-- Two guards, both load-bearing: a host of BOTH groups keeps their assignment
-- rather than losing and regaining it, and a host who already submitted a
-- review keeps theirs always -- dropping it would strand a real grade.
create or replace function reconcile_pnm_group_assignments(
  p_application uuid,
  p_from_group  uuid,
  p_to_group    uuid,
  p_stage       stage,
  out removed   integer,
  out created   integer
)
language plpgsql
security invoker
set search_path = public
as $$
begin
  removed := 0;
  created := 0;

  -- pnm_group_hosts.member_id is NOT NULL, so the NOT IN is safe; with a null
  -- p_to_group the subquery is empty and every old host's assignment goes.
  if p_from_group is not null then
    with gone as (
      delete from review_assignments ra
      where ra.application_id = p_application
        and ra.stage = p_stage
        and ra.reviewer_id in (
          select member_id from pnm_group_hosts where group_id = p_from_group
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
    select count(*) into removed from gone;
  end if;

  if p_to_group is not null then
    with made as (
      insert into review_assignments (application_id, reviewer_id, stage)
      select p_application, h.member_id, p_stage
      from pnm_group_hosts h
      where h.group_id = p_to_group
      on conflict do nothing
      returning 1
    )
    select count(*) into created from made;
  end if;
end;
$$;

revoke all on function reconcile_pnm_group_assignments(uuid, uuid, uuid, stage)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Move, now calling the shared helper
-- ---------------------------------------------------------------------------

create or replace function move_pnm_group_member_core(p_application uuid, p_to_group uuid, p_actor uuid)
returns jsonb
language plpgsql
security invoker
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

  select removed, created
    into v_removed, v_created
  from reconcile_pnm_group_assignments(p_application, v_from, p_to_group, v_to.stage);

  v_to_pool := sync_pnm_group_pool(p_to_group);
  if v_from is not null then
    perform sync_pnm_group_pool(v_from);
  end if;

  insert into application_events (application_id, actor_id, note)
  values (
    p_application,
    p_actor,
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

revoke all on function move_pnm_group_member_core(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Remove: one applicant into the no-show pool
-- ---------------------------------------------------------------------------

-- Take one applicant out of their group for the round. They keep their place in
-- the round itself -- the Groups page lists anyone in no group -- so if they
-- turn up late, re-seating them is an ordinary Move.
create or replace function remove_pnm_group_member_core(p_application uuid, p_stage stage, p_actor uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_from       uuid;
  v_from_label text;
  v_cycle      uuid;
  v_phase      round_phase;
  v_removed    integer := 0;
begin
  select m.group_id, g.label, g.cycle_id
    into v_from, v_from_label, v_cycle
  from pnm_group_members m
  join pnm_groups g on g.id = m.group_id and g.stage = m.stage
  where m.application_id = p_application and m.stage = p_stage;

  -- Already out: idempotent, so a double-tap is not an error.
  if v_from is null then
    return jsonb_build_object('removed', false, 'from_group_id', null, 'assignments_removed', 0);
  end if;

  select current_phase into v_phase from cycles where id = v_cycle;
  if v_phase not in ('setup', 'grading') then
    raise exception 'applicants can only be moved during the setup or grading phases'
      using errcode = 'P0001';
  end if;

  delete from pnm_group_members
  where application_id = p_application and stage = p_stage;

  select removed
    into v_removed
  from reconcile_pnm_group_assignments(p_application, v_from, null, p_stage);

  perform sync_pnm_group_pool(v_from);

  insert into application_events (application_id, actor_id, note)
  values (p_application, p_actor,
          format('Removed from %s (%s) - not checked in', v_from_label, p_stage));

  return jsonb_build_object(
    'removed', true,
    'from_group_id', v_from,
    'assignments_removed', v_removed
  );
end;
$$;

revoke all on function remove_pnm_group_member_core(uuid, stage, uuid)
  from public, anon, authenticated, service_role;

create or replace function remove_pnm_group_member_for_actor(p_application uuid, p_stage stage, p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'remove_pnm_group_member_for_actor is callable only by the service role' using errcode = '42501';
  end if;
  return remove_pnm_group_member_core(p_application, p_stage, p_actor);
end;
$$;

revoke all on function remove_pnm_group_member_for_actor(uuid, stage, uuid) from public, anon, authenticated;
grant execute on function remove_pnm_group_member_for_actor(uuid, stage, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Bulk clear: every no-show out of this round's groups
-- ---------------------------------------------------------------------------

-- One call, loop inside the database. Refuses while nobody at all has been
-- checked in: run before the door opens it would empty every group, which reads
-- as a bug and costs a full regenerate to undo.
create or replace function clear_not_checked_in_pnm_members_core(p_cycle uuid, p_stage stage, p_actor uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_phase   round_phase;
  r         record;
  v_removed integer := 0;
  v_assign  integer := 0;
  v_one     integer;
  v_groups  uuid[] := '{}';
  v_ids     uuid[] := '{}';
begin
  if p_stage not in ('coffee_chat', 'group_showcase') then
    raise exception 'PNM groups only exist for coffee_chat or group_showcase'
      using errcode = 'P0001';
  end if;

  select current_phase into v_phase from cycles where id = p_cycle;
  if v_phase not in ('setup', 'grading') then
    raise exception 'applicants can only be moved during the setup or grading phases'
      using errcode = 'P0001';
  end if;

  if not exists (select 1 from round_attendance where cycle_id = p_cycle and stage = p_stage) then
    raise exception 'no one has been checked in for this round yet' using errcode = 'P0001';
  end if;

  -- FOR UPDATE OF m so a concurrent move cannot reseat someone mid-sweep.
  for r in
    select m.application_id, m.group_id, g.label
      from pnm_group_members m
      join pnm_groups g on g.id = m.group_id and g.stage = m.stage
     where g.cycle_id = p_cycle
       and g.stage = p_stage
       and not exists (
         select 1 from round_attendance ra
          where ra.application_id = m.application_id
            and ra.stage = p_stage
       )
     order by g.label, m.application_id
       for update of m
  loop
    delete from pnm_group_members
    where application_id = r.application_id and stage = p_stage;

    select removed
      into v_one
    from reconcile_pnm_group_assignments(r.application_id, r.group_id, null, p_stage);
    v_assign := v_assign + v_one;

    insert into application_events (application_id, actor_id, note)
    values (r.application_id, p_actor,
            format('Removed from %s (%s) - not checked in', r.label, p_stage));

    v_removed := v_removed + 1;
    v_ids := v_ids || r.application_id;
    if not (r.group_id = any(v_groups)) then
      v_groups := v_groups || r.group_id;
    end if;
  end loop;

  -- Once per affected group, after every removal: a group emptied of one pool
  -- drops back out of 'mixed'.
  perform sync_pnm_group_pool(g) from unnest(v_groups) as g;

  return jsonb_build_object(
    'removed', v_removed,
    'assignments_removed', v_assign,
    'application_ids', to_jsonb(v_ids)
  );
end;
$$;

revoke all on function clear_not_checked_in_pnm_members_core(uuid, stage, uuid)
  from public, anon, authenticated, service_role;

create or replace function clear_not_checked_in_pnm_members_for_actor(p_cycle uuid, p_stage stage, p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'clear_not_checked_in_pnm_members_for_actor is callable only by the service role' using errcode = '42501';
  end if;
  return clear_not_checked_in_pnm_members_core(p_cycle, p_stage, p_actor);
end;
$$;

revoke all on function clear_not_checked_in_pnm_members_for_actor(uuid, stage, uuid) from public, anon, authenticated;
grant execute on function clear_not_checked_in_pnm_members_for_actor(uuid, stage, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Swap: two applicants trade groups
-- ---------------------------------------------------------------------------

-- A swap is net-zero on both groups, so it needs no capacity check and a FULL
-- group is a legal destination -- which a move can never offer. Both membership
-- rows are deleted first and then both inserts land, so check_group_capacity()
-- only ever sees each group back at the count it already held legally.
--
-- Strictly group-to-group: with one side ungrouped this is a move, and saying
-- so is more useful than silently doing something else.
create or replace function swap_pnm_group_members_core(
  p_app_a uuid,
  p_app_b uuid,
  p_stage stage,
  p_actor uuid
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_a_group    uuid;
  v_a_label    text;
  v_a_cycle    uuid;
  v_a_stage    stage;
  v_a_status   application_status;
  v_b_group    uuid;
  v_b_label    text;
  v_b_cycle    uuid;
  v_b_stage    stage;
  v_b_status   application_status;
  v_phase      round_phase;
  v_a_removed  integer := 0;
  v_a_created  integer := 0;
  v_b_removed  integer := 0;
  v_b_created  integer := 0;
  v_a_pool     group_pool;
  v_b_pool     group_pool;
begin
  if p_app_a = p_app_b then
    raise exception 'an applicant cannot be swapped with themselves' using errcode = 'P0001';
  end if;

  select cycle_id, stage, status into v_a_cycle, v_a_stage, v_a_status
  from applications where id = p_app_a;
  select cycle_id, stage, status into v_b_cycle, v_b_stage, v_b_status
  from applications where id = p_app_b;

  if v_a_cycle is null or v_b_cycle is null then
    raise exception 'applicant not found';
  end if;
  if v_a_cycle <> v_b_cycle then
    raise exception 'applicants belong to different cycles';
  end if;
  if v_a_stage <> p_stage or v_b_stage <> p_stage then
    raise exception 'both applicants must be in the % round', p_stage using errcode = 'P0001';
  end if;
  if v_a_status = 'withdrawn' or v_b_status = 'withdrawn' then
    raise exception 'withdrawn applicants cannot be grouped' using errcode = 'P0001';
  end if;

  select m.group_id, g.label into v_a_group, v_a_label
  from pnm_group_members m
  join pnm_groups g on g.id = m.group_id and g.stage = m.stage
  where m.application_id = p_app_a and m.stage = p_stage;

  select m.group_id, g.label into v_b_group, v_b_label
  from pnm_group_members m
  join pnm_groups g on g.id = m.group_id and g.stage = m.stage
  where m.application_id = p_app_b and m.stage = p_stage;

  if v_a_group is null or v_b_group is null then
    raise exception 'both applicants must already be in a group to swap; move one instead'
      using errcode = 'P0001';
  end if;

  if v_a_group = v_b_group then
    return jsonb_build_object(
      'swapped', false,
      'a_from_group_id', v_a_group,
      'a_to_group_id', v_a_group,
      'b_from_group_id', v_b_group,
      'b_to_group_id', v_b_group,
      'assignments_removed', 0,
      'assignments_created', 0
    );
  end if;

  select current_phase into v_phase from cycles where id = v_a_cycle;
  if v_phase not in ('setup', 'grading') then
    raise exception 'applicants can only be moved during the setup or grading phases'
      using errcode = 'P0001';
  end if;

  -- Both out, then both in. Each group ends at the count it started with, so
  -- the capacity trigger passes even when both groups are full.
  delete from pnm_group_members
  where stage = p_stage and application_id in (p_app_a, p_app_b);

  insert into pnm_group_members (group_id, stage, application_id) values
    (v_b_group, p_stage, p_app_a),
    (v_a_group, p_stage, p_app_b);

  select removed, created into v_a_removed, v_a_created
  from reconcile_pnm_group_assignments(p_app_a, v_a_group, v_b_group, p_stage);

  select removed, created into v_b_removed, v_b_created
  from reconcile_pnm_group_assignments(p_app_b, v_b_group, v_a_group, p_stage);

  -- Both sides: a cross-pool swap turns BOTH groups mixed, and a swap that
  -- restores purity drops both back out of it.
  v_a_pool := sync_pnm_group_pool(v_a_group);
  v_b_pool := sync_pnm_group_pool(v_b_group);

  insert into application_events (application_id, actor_id, note) values
    (p_app_a, p_actor, format('Swapped from %s to %s (%s)', v_a_label, v_b_label, p_stage)),
    (p_app_b, p_actor, format('Swapped from %s to %s (%s)', v_b_label, v_a_label, p_stage));

  return jsonb_build_object(
    'swapped', true,
    'a_from_group_id', v_a_group,
    'a_to_group_id', v_b_group,
    'a_from_group_pool', v_a_pool,
    'b_from_group_id', v_b_group,
    'b_to_group_id', v_a_group,
    'b_from_group_pool', v_b_pool,
    'assignments_removed', v_a_removed + v_b_removed,
    'assignments_created', v_a_created + v_b_created
  );
end;
$$;

revoke all on function swap_pnm_group_members_core(uuid, uuid, stage, uuid)
  from public, anon, authenticated, service_role;

create or replace function swap_pnm_group_members_for_actor(
  p_app_a uuid,
  p_app_b uuid,
  p_stage stage,
  p_actor uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'swap_pnm_group_members_for_actor is callable only by the service role' using errcode = '42501';
  end if;
  return swap_pnm_group_members_core(p_app_a, p_app_b, p_stage, p_actor);
end;
$$;

revoke all on function swap_pnm_group_members_for_actor(uuid, uuid, stage, uuid) from public, anon, authenticated;
grant execute on function swap_pnm_group_members_for_actor(uuid, uuid, stage, uuid) to service_role;

commit;
