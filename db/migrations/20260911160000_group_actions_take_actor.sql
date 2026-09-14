-- Group claims and moves, called by the Worker with the service key.
--
-- claim_pnm_group_reviews made the caller (auth.uid()) a host of the group, and
-- move_pnm_group_member recorded the caller in application_events. Under the
-- service key auth.uid() is empty: a claim would try to insert a NULL host and a
-- move would record no actor. Both now take the actor explicitly.
--
-- To avoid two copies of each body drifting apart, the logic moves into a core
-- function that takes the actor and that no client role may execute (the
-- pattern apply_candidate_transition already uses). The existing functions
-- become thin wrappers that pass auth.uid(), so the running Worker keeps
-- working through a deploy; new *_for_actor entry points are service-role only
-- (by grant and in the body, as in 20260911140000) and pass the Worker's actor.
-- Stage 3 drops the auth.uid() wrappers.
--
-- Rules about the data stay in the core: the phase windows, group capacity, one
-- round per applicant, withdrawn applicants cannot be grouped, and — new, since
-- the host is now a parameter rather than the caller — a host must be an active
-- staff member.
--
-- db/schema.sql carries the same definitions.

begin;

-- Claiming a group: the member becomes one of its hosts for the round and gets a
-- review assignment for each applicant in it. The logic lives in
-- claim_pnm_group_core, which takes the member explicitly and no client role may
-- call. Two entry points:
--   claim_pnm_group_reviews(p_group)            the caller claims (auth.uid()) —
--                                               the pre-Worker path, kept until
--                                               the old Worker is retired
--   claim_pnm_group_for_actor(p_group, p_actor) the Worker, with the service key,
--                                               after checking the actor is staff
create or replace function claim_pnm_group_core(p_group uuid, p_member uuid)
returns jsonb
language plpgsql
-- INVOKER, not definer: called through the definer entry points it runs as the
-- table owner; called directly by a client it runs with that client's own
-- rights (RLS today, no table grants after lockdown), so a mis-granted EXECUTE
-- still cannot move applicants or assign hosts.
security invoker
set search_path = public
as $$
declare
  group_stage stage;
  group_cycle uuid;
  v_phase round_phase;
  assigned_n integer;
begin
  -- Hosts are staff. The member used to be the caller, staff by definition; now
  -- it is a parameter, so the data rule is checked here.
  if not exists (
    select 1 from users where id = p_member and role in ('admin', 'member') and is_active
  ) then
    raise exception 'a group host must be an active staff member' using errcode = 'P0001';
  end if;

  select stage, cycle_id into group_stage, group_cycle
  from pnm_groups
  where id = p_group;

  if group_stage is null then
    raise exception 'group not found';
  end if;

  select current_phase into v_phase from cycles where id = group_cycle;

  if v_phase not in ('setup', 'grading') then
    raise exception 'groups can only be claimed during the setup or grading phases' using errcode = 'P0001';
  end if;

  -- Move the reviewer's active host presence to the new group for this round
  delete from pnm_group_hosts
  where member_id = p_member
    and group_id in (
      select id from pnm_groups
      where cycle_id = group_cycle
        and stage = group_stage
    );

  insert into pnm_group_hosts (group_id, member_id)
  values (p_group, p_member)
  on conflict do nothing;

  -- Ensure review assignments exist for this group's applicants
  insert into review_assignments (application_id, reviewer_id, stage)
  select application_id, p_member, group_stage
  from pnm_group_members
  where group_id = p_group
  on conflict do nothing;

  get diagnostics assigned_n = row_count;

  return jsonb_build_object(
    'group_id', p_group,
    'stage', group_stage,
    'assignments_created', assigned_n
  );
end;
$$;

revoke all on function claim_pnm_group_core(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function claim_pnm_group_reviews(p_group uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not is_staff() then
    raise exception 'only staff can claim PNM groups';
  end if;
  return claim_pnm_group_core(p_group, auth.uid());
end;
$$;

create or replace function claim_pnm_group_for_actor(p_group uuid, p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'claim_pnm_group_for_actor is callable only by the service role' using errcode = '42501';
  end if;
  return claim_pnm_group_core(p_group, p_actor);
end;
$$;

revoke all on function claim_pnm_group_for_actor(uuid, uuid) from public, anon, authenticated;
grant execute on function claim_pnm_group_for_actor(uuid, uuid) to service_role;

-- Logic in move_pnm_group_member_core, which takes the actor recorded in
-- application_events explicitly and no client role may call. Entry points, as
-- for claiming: move_pnm_group_member (caller = auth.uid(), admin check; kept
-- until the old Worker is retired) and move_pnm_group_member_for_actor (the
-- Worker, service key, after checking the actor is an admin).
create or replace function move_pnm_group_member_core(p_application uuid, p_to_group uuid, p_actor uuid)
returns jsonb
language plpgsql
-- INVOKER, not definer: called through the definer entry points it runs as the
-- table owner; called directly by a client it runs with that client's own
-- rights (RLS today, no table grants after lockdown), so a mis-granted EXECUTE
-- still cannot move applicants or assign hosts.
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

revoke all on function move_pnm_group_member_core(uuid, uuid, uuid) from public, anon, authenticated, service_role;

create or replace function move_pnm_group_member(p_application uuid, p_to_group uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not current_role_is('admin') then
    raise exception 'only admins can move applicants between PNM groups';
  end if;
  return move_pnm_group_member_core(p_application, p_to_group, auth.uid());
end;
$$;

create or replace function move_pnm_group_member_for_actor(p_application uuid, p_to_group uuid, p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'move_pnm_group_member_for_actor is callable only by the service role' using errcode = '42501';
  end if;
  return move_pnm_group_member_core(p_application, p_to_group, p_actor);
end;
$$;

revoke all on function move_pnm_group_member_for_actor(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function move_pnm_group_member_for_actor(uuid, uuid, uuid) to service_role;

commit;
