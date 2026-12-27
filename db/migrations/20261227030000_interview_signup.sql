-- ===========================================================================
-- Interview sign-up: times an admin sets, and the applicants who book them.
-- ===========================================================================

begin;

-- Whether applicants can see and book the times.
alter table cycles add column interviews_open boolean not null default false;

-- Times an applicant can book a Final Round interview, and who booked them.
-- `capacity` is how many interviews run at once in that slot. Only the Worker
-- reads or writes these; the rules are in set_interview_booking_for_actor and
-- server/src/data/interviews.ts.
create table interview_slots (
  id         uuid primary key default gen_random_uuid(),
  cycle_id   uuid not null references cycles(id) on delete cascade,
  starts_at  timestamptz not null,
  minutes    smallint not null check (minutes between 5 and 240),
  location   text not null default '',
  capacity   smallint not null default 1 check (capacity between 1 and 50),
  created_at timestamptz not null default now(),
  unique (cycle_id, starts_at, location)
);

-- One interview per applicant. A booked slot can't be deleted.
create table interview_bookings (
  application_id uuid primary key references applications(id) on delete cascade,
  slot_id        uuid not null references interview_slots(id),
  created_at     timestamptz not null default now()
);

create index interview_bookings_slot_idx on interview_bookings (slot_id);

revoke all on table interview_slots, interview_bookings from public, anon, authenticated;
alter table interview_slots enable row level security;
alter table interview_bookings enable row level security;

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
  if v_cycle.current_stage <> 'final_round' then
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

  insert into interview_bookings (application_id, slot_id) values (p_application, p_slot)
  on conflict (application_id) do update set slot_id = excluded.slot_id, created_at = now();
  insert into application_events (application_id, actor_id, note)
  values (p_application, p_actor, 'Interview booked for '
          || to_char(v_slot.starts_at at time zone 'America/Los_Angeles', 'FMMon FMDD, FMHH12:MI AM'));
end;
$$;

revoke all on function set_interview_booking_for_actor(uuid, uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function set_interview_booking_for_actor(uuid, uuid, uuid, boolean) to service_role;

-- Someone who leaves the final round gives up an interview still to come. One
-- that has happened stays on record.
create or replace function release_interview_booking() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status in ('withdrawn', 'rejected') or new.stage in ('application', 'coffee_chat') then
    delete from interview_bookings b using interview_slots s
     where b.application_id = new.id and s.id = b.slot_id and s.starts_at > now();
  end if;
  return new;
end;
$$;

revoke all on function release_interview_booking() from public, anon, authenticated;

create trigger release_interview_booking_trg after update of status, stage on applications
  for each row execute function release_interview_booking();

commit;
