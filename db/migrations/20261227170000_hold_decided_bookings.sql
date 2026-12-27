-- ===========================================================================
-- A decision no longer shows in someone's bookings before it is announced.
--
-- Rejecting someone took away the session and interview they had picked, and
-- accepting, rejecting or advancing them stopped them picking another. Either
-- told them they had been decided on. Now only withdrawing, or being put back a
-- round, gives up a booking, and until the cycle moves on a decided applicant
-- signs up as before. A rejected one still leaves their group.
--
-- Bookings already released are not brought back.
-- ===========================================================================

-- Book, move or (with no slot) cancel one applicant's interview, in one step so
-- two people can't take the last place. p_self is the applicant doing it
-- themselves: only while sign-up is open, and not within 24 hours of the
-- interview they already have. Otherwise it is an admin.
create or replace function set_interview_booking_for_actor(
  p_application uuid,
  p_slot        uuid,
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
  v_current interview_slots%rowtype;
  v_slot    interview_slots%rowtype;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'set_interview_booking_for_actor is callable only by the service role' using errcode = '42501';
  end if;

  -- The lock makes a double click, or a withdrawal at the same moment, wait.
  select * into v_app from applications where id = p_application for update;
  if not found then
    raise exception 'Application not found.' using errcode = 'P0001';
  end if;
  select * into v_cycle from cycles where id = v_app.cycle_id;
  if v_cycle.current_stage <> 'group_showcase' then
    raise exception 'Interviews can only be booked during the final round.' using errcode = 'P0001';
  end if;
  if p_self and not v_cycle.interviews_open then
    raise exception 'Interview sign-up is closed.' using errcode = 'P0001';
  end if;

  select s.* into v_current
    from interview_bookings b join interview_slots s on s.id = b.slot_id
   where b.application_id = p_application;
  if p_self and v_current.starts_at < now() + interval '24 hours' then
    raise exception 'Your interview is less than 24 hours away. Contact us to change it.' using errcode = 'P0001';
  end if;

  if p_slot is null then
    if v_current.id is not null then
      delete from interview_bookings where application_id = p_application;
      insert into application_events (application_id, actor_id, note)
      values (p_application, p_actor, 'Interview cancelled');
    end if;
    return;
  end if;

  -- A decision moves someone on, or out, before it is announced. Until the cycle
  -- moves too they book like anyone else: a refusal would tell them.
  if v_app.status = 'withdrawn' or least(v_app.stage, v_cycle.current_stage) <> 'group_showcase' then
    raise exception 'This applicant is not in the final round.' using errcode = 'P0001';
  end if;
  if v_current.id = p_slot then
    return;
  end if;

  select * into v_slot from interview_slots where id = p_slot and cycle_id = v_app.cycle_id for update;
  if not found or (p_self and v_slot.starts_at <= now()) then
    raise exception 'That time is no longer available. Pick another.' using errcode = 'P0001';
  end if;
  if (select count(*) from interview_bookings where slot_id = p_slot) >= v_slot.capacity then
    raise exception 'That time was just taken. Pick another.' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from session_signups g join round_sessions s on s.id = g.session_id
     where g.application_id = p_application
       and s.starts_at < v_slot.starts_at + make_interval(mins => v_slot.minutes)
       and v_slot.starts_at < s.starts_at + make_interval(mins => s.minutes)
  ) then
    raise exception 'That overlaps another session. Pick another time.' using errcode = 'P0001';
  end if;

  insert into interview_bookings (application_id, slot_id) values (p_application, p_slot)
  on conflict (application_id) do update set slot_id = excluded.slot_id, created_at = now();
  insert into application_events (application_id, actor_id, note)
  values (p_application, p_actor, 'Interview booked for '
          || to_char(v_slot.starts_at at time zone 'America/Los_Angeles', 'FMMon FMDD, FMHH12:MI AM'));
end;
$$;

-- Someone who withdraws, or is put back a round, gives up an interview still to
-- come. One that has happened stays on record. Being rejected gives up nothing:
-- it isn't announced until the Decision round, and a booking that vanished would
-- tell them.
create or replace function release_interview_booking() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'withdrawn' or new.stage in ('application', 'coffee_chat') then
    delete from interview_bookings b using interview_slots s
     where b.application_id = new.id and s.id = b.slot_id and s.starts_at > now();
  end if;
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
  -- A decision moves someone on, or out, before it is announced. Until the cycle
  -- moves too they sign up like anyone else: a refusal would tell them.
  v_app.stage := least(v_app.stage, v_cycle.current_stage);
  if v_app.status = 'withdrawn' or v_app.stage <> v_cycle.current_stage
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

-- Someone who withdraws, or is put back a round, gives up a session still to come
-- and their place in its groups. One that has happened stays on record. Being
-- rejected gives up only the place in a group, which they never see: the session
-- is theirs until the Decision round, or its loss would tell them.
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
     and (new.status = 'withdrawn' or new.stage < g.stage);
  return new;
end;
$$;
