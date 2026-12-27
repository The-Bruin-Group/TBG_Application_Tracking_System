-- ===========================================================================
-- Keep a person's session and group in step.
--
-- Leaving the round gives up the group along with the session, picking a session
-- leaves a group that has none, and joining a group no longer overfills its
-- session. Groups made by hand must meet in a session, where the round has them.
-- ===========================================================================

begin;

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
       -- A make-up group that hasn't met yet has no no-shows: its people are
       -- waiting for it (#175). Attendance is per round, not per group, so only a
       -- check-in from an hour before its time onwards counts as the make-up
       -- meeting. With no time set there is no telling, so it is left alone.
       -- A session's groups wait for the session to start and someone in it to
       -- check in: until then "not checked in" only means "not due yet". A group
       -- with no session, in a round that has them, waits for someone in it.
       and (g.session_id is not null or g.is_makeup or not exists (
         select 1 from pnm_groups sg
          where sg.cycle_id = p_cycle and sg.stage = p_stage and sg.session_id is not null and not sg.is_makeup
       ) or exists (
         select 1 from pnm_group_members gm
           join round_attendance ra on ra.application_id = gm.application_id and ra.stage = gm.stage
          where gm.group_id = g.id
       ))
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
  if v_session.id is null and exists (
    select 1 from round_sessions where cycle_id = p_cycle and stage = p_stage and not is_makeup
  ) then
    raise exception 'Nobody selected has a session yet. Place one of them on the Sessions page first.' using errcode = 'P0001';
  end if;
  -- A group in a session that is over is for people who came to it.
  if v_session.starts_at + make_interval(mins => v_session.minutes) <= now() and exists (
    select 1 from unnest(v_ids) x where not exists (
      select 1 from round_attendance where application_id = x and stage = p_stage
    )
  ) then
    raise exception 'That session is over. Check in whoever came, and move the rest to a later one on the Sessions page.'
      using errcode = 'P0001';
  end if;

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

-- Whoever is put in a session's group is signed up for that session, however
-- they got there: drawn, moved, swapped or placed by hand. A group with no
-- session takes them out of one still to come.
create or replace function follow_group_session() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_session round_sessions%rowtype;
begin
  select s.* into v_session from round_sessions s join pnm_groups g on g.session_id = s.id where g.id = new.group_id;
  if v_session.id is null then
    delete from session_signups g using round_sessions s
     where g.application_id = new.application_id and g.stage = new.stage
       and s.id = g.session_id and s.starts_at > now();
    return new;
  end if;
  if exists (
    select 1 from session_signups where application_id = new.application_id and session_id = v_session.id
  ) then
    return new;
  end if;
  -- Someone already seated in another session's group is on their way out: the
  -- other half of a swap, whose sign-up follows in a moment.
  perform 1 from round_sessions where id = v_session.id for no key update;
  if (select count(*) from session_signups g
       where g.session_id = v_session.id and not exists (
         select 1 from pnm_group_members m join pnm_groups o on o.id = m.group_id
          where m.application_id = g.application_id and m.stage = g.stage and o.session_id <> v_session.id
       )) >= v_session.capacity then
    raise exception 'That session is full. Add spots to it on the Sessions page first.' using errcode = 'P0001';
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

-- Put one applicant in a session, move them or (with no session) take them out,
-- in one step so two people can't take the last spot. The round is the one they
-- are in now. p_self is the applicant doing it themselves: only while that kind
-- of session is open, and not within 24 hours of the one they already have.
-- Someone who missed a regular session can still pick a make-up. Otherwise it is
-- an admin.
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

  -- A group goes with its session, so changing one leaves the other. Picking a
  -- session also leaves a group that has none.
  if v_current.id is distinct from p_session then
    select m.group_id into v_group from pnm_group_members m join pnm_groups g on g.id = m.group_id
     where m.application_id = p_application and m.stage = v_app.stage
       and (g.session_id = v_current.id or (p_session is not null and g.session_id is distinct from p_session));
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

-- Someone who leaves the round gives up a session still to come, and their place
-- in its groups. One that has happened stays on record.
create or replace function release_session_signup() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform leave_session_group(new.id, m.group_id)
     from pnm_group_members m
     join pnm_groups g on g.id = m.group_id
     join round_sessions s on s.id = g.session_id
    where m.application_id = new.id and s.starts_at > now()
      and (new.status in ('withdrawn', 'rejected') or new.stage < m.stage);
  delete from session_signups g using round_sessions s
   where g.application_id = new.id and s.id = g.session_id and s.starts_at > now()
     and (new.status in ('withdrawn', 'rejected') or new.stage < g.stage);
  return new;
end;
$$;

-- People left in a group whose session they are no longer signed up for.
select leave_session_group(m.application_id, m.group_id)
  from pnm_group_members m
  join pnm_groups g on g.id = m.group_id
  join round_sessions s on s.id = g.session_id
 where s.starts_at > now()
   and not exists (
     select 1 from session_signups x where x.application_id = m.application_id and x.session_id = g.session_id
   );

commit;
