-- ===========================================================================
-- Interview pick-up: staff put themselves on the interviews applicants book.
-- ===========================================================================

begin;

-- How many interviewers each interview needs, and how many it can take.
alter table cycles
  add column interviewers_min smallint not null default 1,
  add column interviewers_max smallint not null default 5,
  add constraint cycles_interviewers_check
    check (interviewers_min >= 1 and interviewers_min <= interviewers_max and interviewers_max <= 5);

-- Staff interviewing a booked applicant. Goes with the booking, so cancelling an
-- interview frees its interviewers. Written only through set_interviewer.
create table interview_interviewers (
  application_id uuid not null references interview_bookings(application_id) on delete cascade,
  user_id        uuid not null references users(id) on delete cascade,
  created_at     timestamptz not null default now(),
  primary key (application_id, user_id)
);

create index interview_interviewers_user_idx on interview_interviewers (user_id);

revoke all on table interview_interviewers from public, anon, authenticated;
alter table interview_interviewers enable row level security;

-- Put someone on an interview or take them off, in one step so two people can't
-- take the last spot. p_slot is the time the caller was looking at: an interview
-- that has moved since is refused, not silently accepted at its new time.
-- p_self is a member doing it for themselves, only until the interview starts.
create or replace function set_interviewer(
  p_application uuid,
  p_slot        uuid,
  p_user        uuid,
  p_on          boolean,
  p_self        boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_slot  interview_slots%rowtype;
  v_cycle cycles%rowtype;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'set_interviewer is callable only by the service role' using errcode = '42501';
  end if;

  perform 1 from interview_bookings where application_id = p_application and slot_id = p_slot for update;
  if not found then
    raise exception 'This interview was moved or cancelled. Check the list again.' using errcode = 'P0001';
  end if;
  select * into v_slot from interview_slots where id = p_slot;
  select * into v_cycle from cycles where id = v_slot.cycle_id;
  if v_cycle.current_stage <> 'final_round' then
    raise exception 'Interviewers can only be changed during the final round.' using errcode = 'P0001';
  end if;
  if p_self and v_slot.starts_at <= now() then
    raise exception 'This interview has already started. Ask an admin to change it.' using errcode = 'P0001';
  end if;

  if not p_on then
    delete from interview_interviewers where application_id = p_application and user_id = p_user;
    return;
  end if;

  -- The lock keeps one person from taking two overlapping interviews at once.
  perform 1 from users
    where id = p_user and is_active and role in ('admin', 'member') for no key update;
  if not found then
    raise exception 'Only active staff can interview.' using errcode = 'P0001';
  end if;
  if exists (select 1 from interview_interviewers where application_id = p_application and user_id = p_user) then
    return;
  end if;
  if (select count(*) from interview_interviewers where application_id = p_application) >= v_cycle.interviewers_max then
    raise exception 'This interview already has all its interviewers.' using errcode = 'P0001';
  end if;
  if exists (
    select 1
      from interview_interviewers i
      join interview_bookings b on b.application_id = i.application_id
      join interview_slots s on s.id = b.slot_id
     where i.user_id = p_user
       and s.starts_at < v_slot.starts_at + make_interval(mins => v_slot.minutes)
       and v_slot.starts_at < s.starts_at + make_interval(mins => s.minutes)
  ) then
    raise exception 'That overlaps another interview they are on.' using errcode = 'P0001';
  end if;

  insert into interview_interviewers (application_id, user_id) values (p_application, p_user);
end;
$$;

revoke all on function set_interviewer(uuid, uuid, uuid, boolean, boolean) from public, anon, authenticated;
grant execute on function set_interviewer(uuid, uuid, uuid, boolean, boolean) to service_role;

-- An interview at a new time needs interviewers who can make that time.
create or replace function release_moved_interviewers() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from interview_interviewers where application_id = new.application_id;
  return new;
end;
$$;

revoke all on function release_moved_interviewers() from public, anon, authenticated;

create trigger release_moved_interviewers_trg after update of slot_id on interview_bookings
  for each row when (new.slot_id is distinct from old.slot_id)
  execute function release_moved_interviewers();

-- Someone who is no longer active staff gives up interviews still to come.
create or replace function release_former_interviewer() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from interview_interviewers i using interview_bookings b, interview_slots s
   where i.user_id = new.id and b.application_id = i.application_id
     and s.id = b.slot_id and s.starts_at > now();
  return new;
end;
$$;

revoke all on function release_former_interviewer() from public, anon, authenticated;

create trigger release_former_interviewer_trg after update of role, is_active on users
  for each row when (not new.is_active or new.role = 'applicant')
  execute function release_former_interviewer();

commit;
