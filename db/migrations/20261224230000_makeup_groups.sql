-- ===========================================================================
-- Make-up groups (#175).
--
-- A make-up is an ordinary pnm_group marked is_makeup, added after the draw for
-- people who missed the round. Hosting, check-in and grading need no changes;
-- the bulk no-show clear does, since everyone waiting for a make-up is by
-- definition not checked in.
-- ===========================================================================

begin;

alter table pnm_groups add column is_makeup boolean not null default false;

-- Unchanged but for skipping make-up groups that haven't met yet.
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
       -- A make-up group that hasn't met yet has no no-shows: its people are
       -- waiting for it (#175). Attendance is per round, not per group, so only a
       -- check-in from an hour before its time onwards counts as the make-up
       -- meeting. With no time set there is no telling, so it is left alone.
       and (not g.is_makeup or exists (
         select 1 from pnm_group_members gm
           join round_attendance ra
             on ra.application_id = gm.application_id and ra.stage = gm.stage
          where gm.group_id = g.id
            and ra.checked_in_at >= g.scheduled_at - interval '1 hour'
       ))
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

-- ---------------------------------------------------------------------------
-- Make-up groups (#175)
-- ---------------------------------------------------------------------------

-- Add one group to a round that is already drawn, for people who missed it, and
-- seat them. Seating goes through move_pnm_group_member_core, so capacity, the
-- phase window, host assignments and application_events all behave as for an
-- ordinary move. All or nothing: one ineligible applicant refuses the group.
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

  -- generate_pnm_groups refuses once any group exists, so a make-up made first
  -- would block the round's own draw.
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

revoke all on function create_makeup_pnm_group_for_actor(uuid, stage, uuid[], timestamptz, text, uuid) from public, anon, authenticated;
grant execute on function create_makeup_pnm_group_for_actor(uuid, stage, uuid[], timestamptz, text, uuid) to service_role;

-- Delete a make-up group with nobody active in it. False if there is no such
-- make-up. The row lock makes a concurrent placement wait, so nobody can be
-- seated between the check and the delete. Withdrawn and rejected members are
-- hidden on the Groups screen, so they don't block it; they are taken out here,
-- with their hosts' unsubmitted assignments.
create or replace function delete_makeup_pnm_group_for_actor(p_group uuid, p_actor uuid)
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
    raise exception 'delete_makeup_pnm_group_for_actor is callable only by the service role' using errcode = '42501';
  end if;

  select label, stage into v_label, v_stage
  from pnm_groups where id = p_group and is_makeup
  for update;
  if not found then
    return false;
  end if;

  if exists (
    select 1 from pnm_group_members m
      join applications a on a.id = m.application_id
     where m.group_id = p_group and a.status not in ('withdrawn', 'rejected')
  ) then
    raise exception 'move everyone out of this make-up group before deleting it' using errcode = 'P0001';
  end if;

  for v_id in select application_id from pnm_group_members where group_id = p_group loop
    perform reconcile_pnm_group_assignments(v_id, p_group, null, v_stage);
    insert into application_events (application_id, actor_id, note)
    values (v_id, p_actor, format('Removed from %s (%s) - make-up group deleted', v_label, v_stage));
  end loop;

  delete from pnm_groups where id = p_group;
  return true;
end;
$$;

revoke all on function delete_makeup_pnm_group_for_actor(uuid, uuid) from public, anon, authenticated;
grant execute on function delete_makeup_pnm_group_for_actor(uuid, uuid) to service_role;

commit;
