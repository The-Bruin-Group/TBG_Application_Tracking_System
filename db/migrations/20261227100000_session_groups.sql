-- ===========================================================================
-- Groups by session: each session's groups are drawn from the people signed up
-- for it, and hosting and no-shows go by session too.
--
-- A pool with one or two people is now mixed in with the other instead of
-- drawn as a group of its own, with or without sessions.
-- ===========================================================================

begin;

alter table pnm_groups add column session_id uuid;
alter table pnm_groups add constraint pnm_groups_session_fkey
  foreign key (session_id, stage) references round_sessions(id, stage);
create index pnm_groups_session_idx on pnm_groups (session_id);

create or replace function draw_groups_core(
  p_cycle uuid,
  p_stage stage,
  p_session uuid,
  p_groups integer
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_session round_sessions%rowtype;
  v_prefix text;
  v_label_n integer;
  v_people uuid[];
  v_fresh integer;
  v_soph integer;
  v_mixed boolean;
  v_fresh_min integer;
  v_fresh_max integer;
  v_soph_min integer;
  v_soph_max integer;
  v_groups integer;
  v_fresh_groups integer;
  v_pool text;
  v_pool_groups integer;
  v_ids uuid[];
  v_take integer;
  v_from integer;
  v_group uuid;
begin
  select * into v_session from round_sessions where id = p_session;

  v_prefix := case
    when v_session.is_makeup then 'Coffee Chat Make-up '
    when p_stage = 'coffee_chat' then 'Coffee Chat Group '
    else 'Group Showcase Group '
  end;

  -- Number on from the groups already there.
  select coalesce(max(substring(label from '\d+$')::integer), 0) into v_label_n
  from pnm_groups
  where cycle_id = p_cycle and stage = p_stage and label like v_prefix || '%';

  -- Everyone in the round, or in the session, with no group yet.
  select coalesce(array_agg(a.id), '{}'),
         count(*) filter (where a.pool = 'freshman'),
         count(*) filter (where a.pool = 'sophomore_plus')
    into v_people, v_fresh, v_soph
  from applications a
  where a.cycle_id = p_cycle
    and a.stage = p_stage
    and a.status not in ('withdrawn', 'rejected')
    and (p_session is null or exists (
      select 1 from session_signups g where g.application_id = a.id and g.session_id = p_session
    ))
    and not exists (
      select 1 from pnm_group_members m where m.application_id = a.id and m.stage = p_stage
    );

  if v_fresh + v_soph = 0 then
    if exists (
      select 1 from pnm_groups
      where cycle_id = p_cycle and stage = p_stage and (p_session is null or session_id = p_session)
    ) then
      raise exception 'everyone in this % is already in a group',
        case when p_session is null then 'round' else 'session' end using errcode = 'P0001';
    end if;
    return jsonb_build_object('groups_created', 0, 'applicants_assigned', 0);
  end if;

  -- Mirrored by planGroups in the client, which previews the split. The pools
  -- stay apart unless one is too small for a group of its own.
  v_mixed := least(v_fresh, v_soph) between 1 and 2;
  if v_mixed then
    v_groups := coalesce(p_groups, round((v_fresh + v_soph) / 5.0)::integer);
    v_groups := least(greatest(v_groups, ceil((v_fresh + v_soph) / 12.0)::integer), (v_fresh + v_soph) / 2);
  else
    v_fresh_min := ceil(v_fresh / 12.0);
    v_fresh_max := greatest(v_fresh_min, v_fresh / 2);
    v_soph_min := ceil(v_soph / 12.0);
    v_soph_max := greatest(v_soph_min, v_soph / 2);
    v_groups := coalesce(p_groups,
      case when v_fresh > 0 then greatest(1, round(v_fresh / 5.0)::integer) else 0 end
      + case when v_soph > 0 then greatest(1, round(v_soph / 5.0)::integer) else 0 end);
    v_groups := least(greatest(v_groups, v_fresh_min + v_soph_min), v_fresh_max + v_soph_max);
    v_fresh_groups := round(v_groups::numeric * v_fresh / (v_fresh + v_soph));
    v_fresh_groups := least(
      greatest(v_fresh_groups, v_fresh_min, v_groups - v_soph_max),
      v_fresh_max,
      v_groups - v_soph_min
    );
  end if;

  foreach v_pool in array case when v_mixed then array['mixed'] else array['freshman', 'sophomore_plus'] end loop
    v_pool_groups := case v_pool
      when 'mixed' then v_groups
      when 'freshman' then v_fresh_groups
      else v_groups - v_fresh_groups
    end;

    -- In a mixed draw the smaller pool goes first, so its people land together.
    select coalesce(array_agg(id order by
             (v_mixed and (pool = 'freshman') = (v_fresh <= v_soph)) desc, random()), '{}')
      into v_ids
    from applications
    where id = any(v_people) and (v_mixed or pool::text = v_pool);

    v_from := 1;
    for i in 1..v_pool_groups loop
      v_take := cardinality(v_ids) / v_pool_groups
        + case when i <= cardinality(v_ids) % v_pool_groups then 1 else 0 end;
      v_label_n := v_label_n + 1;

      insert into pnm_groups (cycle_id, stage, label, pool, capacity, session_id, scheduled_at, is_makeup)
      values (p_cycle, p_stage, v_prefix || v_label_n, v_pool::group_pool, greatest(5, v_take),
              v_session.id, v_session.starts_at, coalesce(v_session.is_makeup, false))
      returning id into v_group;

      insert into pnm_group_members (group_id, stage, application_id)
      select v_group, p_stage, unnest(v_ids[v_from:v_from + v_take - 1]);
      perform sync_pnm_group_pool(v_group);

      v_from := v_from + v_take;
    end loop;
  end loop;

  return jsonb_build_object('groups_created', v_groups, 'applicants_assigned', v_fresh + v_soph);
end;
$$;

create or replace function draw_pnm_groups(
  p_cycle uuid,
  p_stage stage,
  p_groups integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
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

  if exists (select 1 from round_sessions where cycle_id = p_cycle and stage = p_stage) then
    raise exception 'This round runs in sessions. Draw each session''s groups.' using errcode = 'P0001';
  end if;

  return draw_groups_core(p_cycle, p_stage, null, p_groups);
end;
$$;

-- Draw one session's groups from the people signed up for it who have none yet.
-- p_redraw starts the session over first, unless someone in it has checked in.
-- Runs in grading too: a later session is drawn after an earlier one has met.
create or replace function draw_session_groups(
  p_session uuid,
  p_groups integer default null,
  p_redraw boolean default false,
  p_delete_notes boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session round_sessions%rowtype;
  v_phase   round_phase;
  v_notes   integer;
begin
  -- The first lock holds off anyone signing up; the second, another draw or a
  -- group being made by hand from taking the same label.
  select * into v_session from round_sessions where id = p_session for update;
  if not found then
    raise exception 'That session no longer exists.' using errcode = 'P0001';
  end if;
  select current_phase into v_phase from cycles where id = v_session.cycle_id for update;
  if v_phase not in ('setup', 'grading') then
    raise exception 'groups can only be drawn during the setup or grading phases' using errcode = 'P0001';
  end if;

  if p_redraw then
    if exists (
      select 1 from round_attendance ra
        join pnm_group_members m on m.application_id = ra.application_id and m.stage = ra.stage
        join pnm_groups g on g.id = m.group_id
       where g.session_id = p_session
    ) then
      raise exception 'Someone in this session has checked in, so its groups can''t be redrawn. Move people instead.'
        using errcode = 'P0001';
    end if;

    -- The same warning as reset_pnm_groups: group notes go with their groups.
    perform 1 from pnm_groups where session_id = p_session order by id for update;
    select count(*) into v_notes
      from pnm_group_notes n join pnm_groups g on g.id = n.group_id where g.session_id = p_session;
    if v_notes > 0 and not p_delete_notes then
      raise exception 'These groups have % group note%, which would be deleted with them.',
        v_notes, case when v_notes = 1 then '' else 's' end using errcode = 'PT409';
    end if;

    delete from review_assignments ra
     using pnm_group_members m, pnm_groups g
     where g.session_id = p_session and m.group_id = g.id
       and ra.application_id = m.application_id and ra.stage = g.stage;
    delete from pnm_groups where session_id = p_session;
  end if;

  return draw_groups_core(v_session.cycle_id, v_session.stage, p_session, p_groups);
end;
$$;

revoke all on function draw_pnm_groups(uuid, stage, integer) from public, anon, authenticated;
revoke all on function draw_groups_core(uuid, stage, uuid, integer) from public, anon, authenticated;
revoke all on function draw_session_groups(uuid, integer, boolean, boolean) from public, anon, authenticated;
grant execute on function draw_session_groups(uuid, integer, boolean, boolean) to service_role;

create or replace function reset_pnm_groups(p_cycle uuid, p_stage stage, p_delete_notes boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  removed_n integer := 0;
  v_notes   integer;
begin

  if p_stage not in ('coffee_chat', 'group_showcase') then
    raise exception 'PNM groups only exist for coffee_chat or group_showcase';
  end if;

  if exists (select 1 from round_sessions where cycle_id = p_cycle and stage = p_stage) then
    raise exception 'This round runs in sessions. Redraw one session''s groups at a time.' using errcode = 'P0001';
  end if;

  -- Group notes go with their groups, so the admin has to say so. The lock holds
  -- off a note being written between this check and the delete.
  perform 1 from pnm_groups where cycle_id = p_cycle and stage = p_stage order by id for update;
  select count(*) into v_notes
    from pnm_group_notes n join pnm_groups g on g.id = n.group_id
   where g.cycle_id = p_cycle and g.stage = p_stage;
  if v_notes > 0 and not p_delete_notes then
    raise exception 'These groups have % group note%, which would be deleted with them.',
      v_notes, case when v_notes = 1 then '' else 's' end using errcode = 'PT409';
  end if;

  delete from review_assignments ra
  using applications a
  where ra.application_id = a.id
    and a.cycle_id = p_cycle
    and ra.stage = p_stage;

  with deleted as (
    delete from pnm_groups
    where cycle_id = p_cycle and stage = p_stage
    returning 1
  )
  select count(*) into removed_n from deleted;

  return jsonb_build_object('groups_removed', removed_n);
end;
$$;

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
  group_session uuid;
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

  select stage, cycle_id, session_id into group_stage, group_cycle, group_session
  from pnm_groups
  where id = p_group;

  if group_stage is null then
    raise exception 'group not found';
  end if;

  select current_phase into v_phase from cycles where id = group_cycle;

  if v_phase not in ('setup', 'grading') then
    raise exception 'groups can only be claimed during the setup or grading phases' using errcode = 'P0001';
  end if;

  -- Move the reviewer's active host presence to the new group for this round, or
  -- for this session where the round has them: they can host at each one.
  delete from pnm_group_hosts
  where member_id = p_member
    and group_id in (
      select id from pnm_groups
      where cycle_id = group_cycle
        and stage = group_stage
        and session_id is not distinct from group_session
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
       -- A session's groups wait for the session to start and someone in it to
       -- check in: until then "not checked in" only means "not due yet".
       and (g.session_id is null or (g.scheduled_at <= now() and exists (
         select 1 from pnm_groups sg
           join pnm_group_members sm on sm.group_id = sg.id
           join round_attendance ra on ra.application_id = sm.application_id and ra.stage = sm.stage
          where sg.session_id = g.session_id
       )))
       and (not g.is_makeup or g.session_id is not null or exists (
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
  v_session round_sessions%rowtype;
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

  -- The group meets in the session its people signed up for. Anyone in it who
  -- hadn't picked one joins them.
  if (select count(distinct session_id) from session_signups
       where application_id = any(v_ids) and stage = p_stage) > 1 then
    raise exception 'they signed up for different sessions' using errcode = 'P0001';
  end if;
  select s.* into v_session from round_sessions s
    join session_signups g on g.session_id = s.id
   where g.application_id = any(v_ids) and g.stage = p_stage limit 1;

  -- Named and numbered as draw_pnm_groups does, so the two mix.
  v_prefix := case when v_session.is_makeup then 'Coffee Chat Make-up ' when p_stage = 'coffee_chat' then 'Coffee Chat Group ' else 'Group Showcase Group ' end;
  select v_prefix || coalesce(max(substring(label from '\d+$')::integer), 0) + 1 into v_label
  from pnm_groups
  where cycle_id = p_cycle and stage = p_stage and label like v_prefix || '%';

  -- The pool is a placeholder until the first move derives it.
  insert into pnm_groups (cycle_id, stage, label, pool, capacity, session_id, scheduled_at, is_makeup)
  values (p_cycle, p_stage, v_label, 'mixed', greatest(5, cardinality(v_ids)),
          v_session.id, v_session.starts_at, coalesce(v_session.is_makeup, false))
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

-- Take someone out of a group because they are leaving its session.
create or replace function leave_session_group(p_application uuid, p_group uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_stage stage;
begin
  delete from pnm_group_members where application_id = p_application and group_id = p_group
  returning stage into v_stage;
  if found then
    perform reconcile_pnm_group_assignments(p_application, p_group, null, v_stage);
    perform sync_pnm_group_pool(p_group);
  end if;
end;
$$;

revoke all on function leave_session_group(uuid, uuid) from public, anon, authenticated;

-- Whoever is put in a session's group is signed up for that session, however
-- they got there: drawn, moved, swapped or placed by hand.
create or replace function follow_group_session() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_session round_sessions%rowtype;
begin
  select s.* into v_session from round_sessions s join pnm_groups g on g.session_id = s.id where g.id = new.group_id;
  if v_session.id is null or exists (
    select 1 from session_signups where application_id = new.application_id and session_id = v_session.id
  ) then
    return new;
  end if;
  if exists (
    select 1 from interview_bookings b join interview_slots i on i.id = b.slot_id
     where b.application_id = new.application_id
       and i.starts_at < v_session.starts_at + make_interval(mins => v_session.minutes)
       and v_session.starts_at < i.starts_at + make_interval(mins => i.minutes)
  ) then
    raise exception 'That session overlaps their interview.' using errcode = 'P0001';
  end if;
  insert into session_signups (application_id, stage, session_id)
  values (new.application_id, new.stage, v_session.id)
  on conflict (application_id, stage) do update set session_id = excluded.session_id, created_at = now();
  return new;
end;
$$;

revoke all on function follow_group_session() from public, anon, authenticated;

create trigger follow_group_session_trg after insert on pnm_group_members
  for each row execute function follow_group_session();

create or replace function set_session_signup_for_actor(
  p_application uuid,
  p_session     uuid,
  p_actor       uuid,
  p_self        boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_app     applications%rowtype;
  v_cycle   cycles%rowtype;
  v_current round_sessions%rowtype;
  v_session round_sessions%rowtype;
  v_missed  boolean := false;
  v_group   uuid;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'set_session_signup_for_actor is callable only by the service role' using errcode = '42501';
  end if;

  -- The lock makes a double click, or a withdrawal at the same moment, wait.
  select * into v_app from applications where id = p_application for update;
  if not found then
    raise exception 'Application not found.' using errcode = 'P0001';
  end if;
  select * into v_cycle from cycles where id = v_app.cycle_id;
  if v_app.status in ('withdrawn', 'rejected') or v_app.stage <> v_cycle.current_stage
     or v_app.stage not in ('coffee_chat', 'group_showcase') then
    raise exception 'This applicant is not in a round with sessions.' using errcode = 'P0001';
  end if;

  select s.* into v_current
    from session_signups g join round_sessions s on s.id = g.session_id
   where g.application_id = p_application and g.stage = v_app.stage;

  if p_self then
    if exists (select 1 from round_attendance where application_id = p_application and stage = v_app.stage) then
      raise exception 'You have already checked in for this round.' using errcode = 'P0001';
    end if;
    v_missed := not v_current.is_makeup
      and v_current.starts_at + make_interval(mins => v_current.minutes) <= now();
    if v_current.id is not null and not v_missed then
      if v_current.starts_at < now() + interval '24 hours' then
        raise exception 'Your session is less than 24 hours away. Contact us to change it.' using errcode = 'P0001';
      end if;
      if exists (select 1 from pnm_groups where session_id = v_current.id) then
        raise exception 'The groups for your session are set. Contact us to change it.' using errcode = 'P0001';
      end if;
      if not session_signup_open(v_cycle, v_current) then
        raise exception 'Sign-up is closed. Contact us to change your session.' using errcode = 'P0001';
      end if;
    end if;
  end if;

  -- A group goes with its session, so changing one leaves the other.
  if v_current.id is distinct from p_session then
    select m.group_id into v_group from pnm_group_members m join pnm_groups g on g.id = m.group_id
     where m.application_id = p_application and m.stage = v_app.stage and g.session_id = v_current.id;
  end if;

  if p_session is null then
    if v_missed then
      raise exception 'That session is over. Pick a make-up instead.' using errcode = 'P0001';
    end if;
    if v_current.id is not null then
      perform leave_session_group(p_application, v_group);
      delete from session_signups where application_id = p_application and stage = v_app.stage;
      insert into application_events (application_id, actor_id, note)
      values (p_application, p_actor, 'Session cancelled');
    end if;
    return;
  end if;
  if v_current.id = p_session then
    return;
  end if;

  select * into v_session from round_sessions
   where id = p_session and cycle_id = v_app.cycle_id and stage = v_app.stage for update;
  if not found or (p_self and v_session.starts_at <= now()) then
    raise exception 'That session is no longer available. Pick another.' using errcode = 'P0001';
  end if;
  if p_self and not session_signup_open(v_cycle, v_session) then
    raise exception 'Sign-up is closed.' using errcode = 'P0001';
  end if;
  if v_missed and not v_session.is_makeup then
    raise exception 'You missed your session. Pick a make-up instead.' using errcode = 'P0001';
  end if;
  if p_self and exists (select 1 from pnm_groups where session_id = p_session) then
    raise exception 'The groups for that session are already set. Contact us to join it.' using errcode = 'P0001';
  end if;
  if (select count(*) from session_signups where session_id = p_session) >= v_session.capacity then
    raise exception 'That session just filled up. Pick another.' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from interview_bookings b join interview_slots s on s.id = b.slot_id
     where b.application_id = p_application
       and s.starts_at < v_session.starts_at + make_interval(mins => v_session.minutes)
       and v_session.starts_at < s.starts_at + make_interval(mins => s.minutes)
  ) then
    raise exception 'That overlaps the interview. Pick another time.' using errcode = 'P0001';
  end if;

  perform leave_session_group(p_application, v_group);
  insert into session_signups (application_id, stage, session_id) values (p_application, v_app.stage, p_session)
  on conflict (application_id, stage) do update set session_id = excluded.session_id, created_at = now();
  insert into application_events (application_id, actor_id, note)
  values (p_application, p_actor, format('Signed up for the %s on %s',
          case when v_session.is_makeup then 'make-up coffee chat'
               when v_session.stage = 'coffee_chat' then 'coffee chat' else 'showcase' end,
          to_char(v_session.starts_at at time zone 'America/Los_Angeles', 'FMMon FMDD, FMHH12:MI AM')));
end;
$$;

commit;
