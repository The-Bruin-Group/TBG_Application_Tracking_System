-- ===========================================================================
-- Group Showcase and Final Round become one round of the cycle.
--
-- Nobody is cut between them, so applications already share one stage. The cycle
-- did not: moving it to final_round hid the groups and check-in, and interviews
-- could not be booked until every showcase was over. `group_showcase` now stands
-- for both. Reviews, rubrics, assignments and staff sign-ups keep `final_round`,
-- which is what tells an interview from a showcase.
-- ===========================================================================

begin;

-- Without the trigger, which would send the cycle back to its setup phase.
alter table cycles disable trigger reset_phase_on_stage_change_trg;
update cycles set current_stage = 'group_showcase' where current_stage = 'final_round';
alter table cycles enable trigger reset_phase_on_stage_change_trg;

alter table cycles add constraint cycles_round_ck check (current_stage <> 'final_round');

-- Both unchanged but for the round they check.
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

  insert into interview_bookings (application_id, slot_id) values (p_application, p_slot)
  on conflict (application_id) do update set slot_id = excluded.slot_id, created_at = now();
  insert into application_events (application_id, actor_id, note)
  values (p_application, p_actor, 'Interview booked for '
          || to_char(v_slot.starts_at at time zone 'America/Los_Angeles', 'FMMon FMDD, FMHH12:MI AM'));
end;
$$;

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

commit;
