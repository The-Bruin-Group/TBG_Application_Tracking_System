-- ===========================================================================
-- Interviews no longer need or allow a set number of interviewers.
--
-- cycles.interviewers_min and interviewers_max stay for now: the live Worker
-- reads them until the deploy that follows this migration. Drop them later.
-- ===========================================================================

begin;

-- Put someone on an interview or take them off. Any number can be on one.
-- p_slot is the time the caller was looking at: an interview that has moved
-- since is refused, not silently accepted at its new time.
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
  if v_cycle.current_stage <> 'group_showcase' then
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

commit;
