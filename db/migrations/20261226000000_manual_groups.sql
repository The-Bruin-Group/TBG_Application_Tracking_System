-- ===========================================================================
-- Groups made by hand, and moves into full groups.
--
--   * Moving someone into a full group makes room for them, up to 12.
--   * create_pnm_group_for_actor makes one group from hand-picked applicants.
--   * generate_pnm_groups draws whoever is not in a group yet, instead of
--     refusing once any group exists. It also stops drawing rejected applicants,
--     whom the Groups screen has never shown.
--   * delete_pnm_group_for_actor deletes any empty group, replacing the version
--     that only took make-ups.
-- ===========================================================================

begin;

create or replace function generate_pnm_groups(
  p_cycle uuid,
  p_stage stage,
  p_size integer default 5
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  freshman_ids uuid[] := '{}';
  sophomore_ids uuid[] := '{}';
  batch uuid[];
  group_id uuid;
  group_n integer := 0;
  created_n integer := 0;
  assigned_n integer := 0;
  label_prefix text;
  
  n_fresh integer;
  g_fresh integer;
  base_fresh integer;
  extra_fresh integer;
  take_fresh integer;
  i integer;

  n_soph integer;
  g_soph integer;
  base_soph integer;
  extra_soph integer;
  take_soph integer;
  v_phase round_phase;
begin

  -- The lock keeps a group being made by hand from taking the same label.
  select current_phase into v_phase from cycles where id = p_cycle for update;

  if v_phase is distinct from 'setup' then
    raise exception 'groups can only be generated during the setup phase' using errcode = 'P0001';
  end if;

  if p_stage not in ('coffee_chat', 'group_showcase') then
    raise exception 'PNM groups can only be generated for coffee_chat or group_showcase';
  end if;

  if p_size < 2 or p_size > 12 then
    raise exception 'group size must be between 2 and 12, got %', p_size;
  end if;

  label_prefix := case
    when p_stage = 'coffee_chat' then 'Coffee Chat Group '
    else 'Group Showcase Group '
  end;

  -- Number on from the groups already there.
  select coalesce(max(substring(label from '\d+$')::integer), 0) into group_n
  from pnm_groups
  where cycle_id = p_cycle and stage = p_stage and label like label_prefix || '%';

  select coalesce(array_agg(id order by random()), '{}')
    into freshman_ids
  from applications
  where cycle_id = p_cycle
    and stage = p_stage
    and status not in ('withdrawn', 'rejected')
    and pool = 'freshman'
    and not exists (
      select 1 from pnm_group_members m where m.application_id = applications.id and m.stage = p_stage
    );

  select coalesce(array_agg(id order by random()), '{}')
    into sophomore_ids
  from applications
  where cycle_id = p_cycle
    and stage = p_stage
    and status not in ('withdrawn', 'rejected')
    and pool = 'sophomore_plus'
    and not exists (
      select 1 from pnm_group_members m where m.application_id = applications.id and m.stage = p_stage
    );

  if cardinality(freshman_ids) + cardinality(sophomore_ids) = 0
     and exists (select 1 from pnm_groups where cycle_id = p_cycle and stage = p_stage) then
    raise exception 'everyone in this round is already in a group' using errcode = 'P0001';
  end if;

  -- 1. Balanced partitioning for pure Freshman groups
  n_fresh := coalesce(array_length(freshman_ids, 1), 0);
  if n_fresh > 0 then
    g_fresh := greatest(1, round(n_fresh::numeric / p_size::numeric)::integer);
    base_fresh := n_fresh / g_fresh;
    extra_fresh := n_fresh % g_fresh;

    for i in 1..g_fresh loop
      take_fresh := case when i <= extra_fresh then base_fresh + 1 else base_fresh end;
      batch := freshman_ids[1:take_fresh];
      freshman_ids := freshman_ids[take_fresh + 1:coalesce(array_length(freshman_ids, 1), 0)];
      group_n := group_n + 1;

      insert into pnm_groups (cycle_id, stage, label, pool, capacity)
      values (p_cycle, p_stage, label_prefix || group_n, 'freshman', greatest(p_size, take_fresh))
      returning id into group_id;

      insert into pnm_group_members (group_id, stage, application_id)
      select group_id, p_stage, unnest(batch);

      created_n := created_n + 1;
      assigned_n := assigned_n + coalesce(array_length(batch, 1), 0);
    end loop;
  end if;

  -- 2. Balanced partitioning for pure Sophomore+ groups
  n_soph := coalesce(array_length(sophomore_ids, 1), 0);
  if n_soph > 0 then
    g_soph := greatest(1, round(n_soph::numeric / p_size::numeric)::integer);
    base_soph := n_soph / g_soph;
    extra_soph := n_soph % g_soph;

    for i in 1..g_soph loop
      take_soph := case when i <= extra_soph then base_soph + 1 else base_soph end;
      batch := sophomore_ids[1:take_soph];
      sophomore_ids := sophomore_ids[take_soph + 1:coalesce(array_length(sophomore_ids, 1), 0)];
      group_n := group_n + 1;

      insert into pnm_groups (cycle_id, stage, label, pool, capacity)
      values (p_cycle, p_stage, label_prefix || group_n, 'sophomore_plus', greatest(p_size, take_soph))
      returning id into group_id;

      insert into pnm_group_members (group_id, stage, application_id)
      select group_id, p_stage, unnest(batch);

      created_n := created_n + 1;
      assigned_n := assigned_n + coalesce(array_length(batch, 1), 0);
    end loop;
  end if;

  return jsonb_build_object(
    'groups_created', created_n,
    'applicants_assigned', assigned_n
  );
end;
$$;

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
  -- As large as generate_pnm_groups will draw.
  v_max       constant integer := 12;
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
  where id = p_application
  for no key update;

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

  -- Both groups, always in the same order, so two moves at once can neither
  -- overfill one nor deadlock.
  perform 1 from pnm_groups where id in (p_to_group, v_from) order by id for no key update;
  select capacity into v_to.capacity from pnm_groups where id = p_to_group;

  -- The drawn size is a target, not a limit: an admin placing someone in a full
  -- group makes room for them, up to v_max.
  select count(*) into v_filled from pnm_group_members where group_id = p_to_group;
  if v_filled >= greatest(v_to.capacity, v_max) then
    raise exception '% is full (% applicants)', v_to.label, v_filled using errcode = 'P0001';
  elsif v_filled >= v_to.capacity then
    update pnm_groups set capacity = v_filled + 1 where id = p_to_group;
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

-- Unchanged but for a comment.
create or replace function create_makeup_pnm_group_for_actor(
  p_cycle        uuid,
  p_stage        stage,
  p_applications uuid[],
  p_scheduled_at timestamptz,
  p_location     text,
  p_actor        uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_phase  round_phase;
  v_ids    uuid[];
  v_id     uuid;
  v_group  uuid;
  v_prefix text;
  v_label  text;
  v_n      integer := 1;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'create_makeup_pnm_group_for_actor is callable only by the service role' using errcode = '42501';
  end if;

  if p_stage not in ('coffee_chat', 'group_showcase') then
    raise exception 'PNM groups only exist for coffee_chat or group_showcase' using errcode = 'P0001';
  end if;

  -- The lock keeps two admins from picking the same label.
  select current_phase into v_phase from cycles where id = p_cycle for update;
  if v_phase is null or v_phase not in ('setup', 'grading') then
    raise exception 'make-up groups can only be added during the setup or grading phases'
      using errcode = 'P0001';
  end if;

  -- Someone can only have missed a round that has been drawn.
  if not exists (
    select 1 from pnm_groups where cycle_id = p_cycle and stage = p_stage and not is_makeup
  ) then
    raise exception 'generate this round''s groups before adding a make-up group' using errcode = 'P0001';
  end if;

  select array_agg(distinct x) into v_ids from unnest(p_applications) x where x is not null;
  if coalesce(cardinality(v_ids), 0) not between 1 and 12 then
    raise exception 'a make-up group needs between 1 and 12 applicants' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from round_attendance where stage = p_stage and application_id = any(v_ids)
  ) then
    raise exception 'someone selected has already checked in for this round' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from applications where id = any(v_ids) and status = 'rejected'
  ) then
    raise exception 'rejected applicants cannot be put in a make-up group' using errcode = 'P0001';
  end if;

  v_prefix := case when p_stage = 'coffee_chat' then 'Coffee Chat' else 'Group Showcase' end;
  loop
    v_label := format('%s Make-up %s', v_prefix, v_n);
    exit when not exists (
      select 1 from pnm_groups where cycle_id = p_cycle and stage = p_stage and label = v_label
    );
    v_n := v_n + 1;
  end loop;

  -- The pool is a placeholder until the first move derives it. Room for at least
  -- five, so a later no-show can join instead of needing a group of their own.
  insert into pnm_groups (cycle_id, stage, label, pool, capacity, scheduled_at, location, is_makeup)
  values (p_cycle, p_stage, v_label, 'mixed', greatest(5, cardinality(v_ids)),
          p_scheduled_at, nullif(btrim(p_location), ''), true)
  returning id into v_group;

  foreach v_id in array v_ids loop
    -- The move would take someone out of the group they are already in. Checked
    -- on its result, so a seat given a moment ago is caught too.
    if move_pnm_group_member_core(v_id, v_group, p_actor) ->> 'from_group_id' is not null then
      raise exception 'someone selected is already in a group for this round' using errcode = 'P0001';
    end if;
  end loop;

  return jsonb_build_object(
    'group_id', v_group,
    'label', v_label,
    'applicants_assigned', cardinality(v_ids)
  );
end;
$$;

-- Make one group from applicants an admin picked, who must not be in one yet.
-- Seating goes through move_pnm_group_member_core, so the phase window, host
-- assignments and application_events all behave as for an ordinary move. All or
-- nothing: one ineligible applicant refuses the group.
create or replace function create_pnm_group_for_actor(
  p_cycle        uuid,
  p_stage        stage,
  p_applications uuid[],
  p_actor        uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_phase  round_phase;
  v_ids    uuid[];
  v_id     uuid;
  v_group  uuid;
  v_prefix text;
  v_label  text;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'create_pnm_group_for_actor is callable only by the service role' using errcode = '42501';
  end if;

  if p_stage not in ('coffee_chat', 'group_showcase') then
    raise exception 'PNM groups only exist for coffee_chat or group_showcase' using errcode = 'P0001';
  end if;

  -- The lock keeps two admins, or an admin and the draw, from picking the same label.
  select current_phase into v_phase from cycles where id = p_cycle for update;
  if v_phase is null or v_phase not in ('setup', 'grading') then
    raise exception 'groups can only be added during the setup or grading phases' using errcode = 'P0001';
  end if;

  select array_agg(distinct x) into v_ids from unnest(p_applications) x where x is not null;
  if coalesce(cardinality(v_ids), 0) not between 1 and 12 then
    raise exception 'a group needs between 1 and 12 applicants' using errcode = 'P0001';
  end if;

  if exists (select 1 from applications where id = any(v_ids) and status = 'rejected') then
    raise exception 'rejected applicants cannot be grouped' using errcode = 'P0001';
  end if;

  -- Named and numbered as generate_pnm_groups does, so the two mix.
  v_prefix := case when p_stage = 'coffee_chat' then 'Coffee Chat Group ' else 'Group Showcase Group ' end;
  select v_prefix || coalesce(max(substring(label from '\d+$')::integer), 0) + 1 into v_label
  from pnm_groups
  where cycle_id = p_cycle and stage = p_stage and label like v_prefix || '%';

  -- The pool is a placeholder until the first move derives it.
  insert into pnm_groups (cycle_id, stage, label, pool, capacity)
  values (p_cycle, p_stage, v_label, 'mixed', greatest(5, cardinality(v_ids)))
  returning id into v_group;

  foreach v_id in array v_ids loop
    -- The move would take someone out of the group they are already in.
    if move_pnm_group_member_core(v_id, v_group, p_actor) ->> 'from_group_id' is not null then
      raise exception 'someone selected is already in a group for this round' using errcode = 'P0001';
    end if;
  end loop;

  return jsonb_build_object(
    'group_id', v_group,
    'label', v_label,
    'applicants_assigned', cardinality(v_ids)
  );
end;
$$;

revoke all on function create_pnm_group_for_actor(uuid, stage, uuid[], uuid) from public, anon, authenticated;
grant execute on function create_pnm_group_for_actor(uuid, stage, uuid[], uuid) to service_role;

-- Delete a group with nobody active in it. False if there is no such group. The
-- row lock makes a concurrent placement wait, so nobody can be seated between
-- the check and the delete. Withdrawn and rejected members are hidden on the
-- Groups screen, so they don't block it; they are taken out here, with their
-- hosts' unsubmitted assignments.
create or replace function delete_pnm_group_for_actor(p_group uuid, p_actor uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_label text;
  v_stage stage;
  v_id    uuid;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'delete_pnm_group_for_actor is callable only by the service role' using errcode = '42501';
  end if;

  select label, stage into v_label, v_stage
  from pnm_groups where id = p_group
  for update;
  if not found then
    return false;
  end if;

  if exists (
    select 1 from pnm_group_members m
      join applications a on a.id = m.application_id
     where m.group_id = p_group and a.status not in ('withdrawn', 'rejected')
  ) then
    raise exception 'move everyone out of this group before deleting it' using errcode = 'P0001';
  end if;

  for v_id in select application_id from pnm_group_members where group_id = p_group loop
    perform reconcile_pnm_group_assignments(v_id, p_group, null, v_stage);
    insert into application_events (application_id, actor_id, note)
    values (v_id, p_actor, format('Removed from %s (%s) - group deleted', v_label, v_stage));
  end loop;

  delete from pnm_groups where id = p_group;
  return true;
end;
$$;

revoke all on function delete_pnm_group_for_actor(uuid, uuid) from public, anon, authenticated;
grant execute on function delete_pnm_group_for_actor(uuid, uuid) to service_role;

drop function delete_makeup_pnm_group_for_actor(uuid, uuid);

commit;
