-- ===========================================================================
-- Session sign-up: coffee chat, make-up and showcase times an admin sets, and
-- the applicants who pick them.
-- ===========================================================================

begin;

-- Whether applicants can see and pick the sessions of each kind.
alter table cycles
  add column coffee_chats_open boolean not null default false,
  add column makeups_open      boolean not null default false,
  add column showcases_open    boolean not null default false;

-- Times a coffee chat or showcase runs, and who picked them. `capacity` is how
-- many applicants fit. Only the Worker reads or writes these; the rules are in
-- set_session_signup_for_actor and server/src/data/sessions.ts.
create table round_sessions (
  id         uuid primary key default gen_random_uuid(),
  cycle_id   uuid not null references cycles(id) on delete cascade,
  stage      stage not null check (stage in ('coffee_chat', 'group_showcase')),
  is_makeup  boolean not null default false,
  starts_at  timestamptz not null,
  minutes    smallint not null check (minutes between 5 and 480),
  location   text not null default '',
  capacity   smallint not null check (capacity between 1 and 500),
  created_at timestamptz not null default now(),
  constraint round_sessions_makeup_ck check (not is_makeup or stage = 'coffee_chat'),
  unique (cycle_id, stage, starts_at, location),
  unique (id, stage)
);

-- One session per applicant per round, regular or make-up. A session someone has
-- picked can't be deleted.
create table session_signups (
  application_id uuid not null references applications(id) on delete cascade,
  stage          stage not null,
  session_id     uuid not null,
  created_at     timestamptz not null default now(),
  primary key (application_id, stage),
  foreign key (session_id, stage) references round_sessions(id, stage)
);

create index session_signups_session_idx on session_signups (session_id);

revoke all on table round_sessions, session_signups from public, anon, authenticated;
alter table round_sessions enable row level security;
alter table session_signups enable row level security;

-- Whether applicants can sign up for this kind of session.
create or replace function session_signup_open(p_cycle cycles, p_session round_sessions)
returns boolean
language sql
immutable
set search_path = public
as $$
  select case
    when p_session.is_makeup then p_cycle.makeups_open
    when p_session.stage = 'coffee_chat' then p_cycle.coffee_chats_open
    else p_cycle.showcases_open
  end;
$$;

revoke all on function session_signup_open(cycles, round_sessions) from public, anon, authenticated;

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
      if not session_signup_open(v_cycle, v_current) then
        raise exception 'Sign-up is closed. Contact us to change your session.' using errcode = 'P0001';
      end if;
    end if;
  end if;

  if p_session is null then
    if v_missed then
      raise exception 'That session is over. Pick a make-up instead.' using errcode = 'P0001';
    end if;
    if v_current.id is not null then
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

  insert into session_signups (application_id, stage, session_id) values (p_application, v_app.stage, p_session)
  on conflict (application_id, stage) do update set session_id = excluded.session_id, created_at = now();
  insert into application_events (application_id, actor_id, note)
  values (p_application, p_actor, format('Signed up for the %s on %s',
          case when v_session.is_makeup then 'make-up coffee chat'
               when v_session.stage = 'coffee_chat' then 'coffee chat' else 'showcase' end,
          to_char(v_session.starts_at at time zone 'America/Los_Angeles', 'FMMon FMDD, FMHH12:MI AM')));
end;
$$;

revoke all on function set_session_signup_for_actor(uuid, uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function set_session_signup_for_actor(uuid, uuid, uuid, boolean) to service_role;

-- Someone who leaves the round gives up a session still to come. One that has
-- happened stays on record.
create or replace function release_session_signup() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from session_signups g using round_sessions s
   where g.application_id = new.id and s.id = g.session_id and s.starts_at > now()
     and (new.status in ('withdrawn', 'rejected') or new.stage < g.stage);
  return new;
end;
$$;

revoke all on function release_session_signup() from public, anon, authenticated;

create trigger release_session_signup_trg after update of status, stage on applications
  for each row execute function release_session_signup();

-- Unchanged but for refusing a time that overlaps their session.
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

  -- Showcase and final round are one cohort, so candidates sit at either.
  if v_app.status in ('withdrawn', 'rejected') or v_app.stage not in ('group_showcase', 'final_round') then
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

commit;
