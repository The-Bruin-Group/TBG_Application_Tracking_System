-- ===========================================================================
-- Interview pick-up: set_interviewer and the two release triggers.
--
--   P1. Picking up takes a spot; past the cycle's most, it is refused.
--   P2. Nobody is on two interviews that overlap; back to back is fine.
--   P3. A stale time is refused, and so is anyone who is not active staff.
--   P4. Members change their own only until it starts; admins any time.
--   P5. Moving the applicant frees every interviewer; so does cancelling.
--   P6. Someone deactivated gives up interviews to come, not past ones.
--   P7. A cycle's limits stay between 1 and 5, in order.
-- ===========================================================================

begin;

insert into cycles (id, name, season, year, current_stage, current_phase, applications_open_at, applications_close_at, interviewers_max)
values ('6b000000-0000-4000-8000-0000000000c1', 'Pickup', 'fall', 2047, 'group_showcase', 'setup', now() - interval '9 days', now(), 2);
insert into auth.users (id, email, raw_user_meta_data)
select ('6b000000-0000-4000-8000-00000000000' || n)::uuid, 'pick' || n || '@bruingroup.test',
       jsonb_build_object('first_name', 'Pick', 'last_name', 'N' || n)
  from generate_series(1, 4) n;
-- 1 to 3 are members; 4 stays an applicant.
update public.users set role = 'member' where email in ('pick1@bruingroup.test', 'pick2@bruingroup.test', 'pick3@bruingroup.test');
insert into applications (id, cycle_id, first_name, last_name, email, grad_year, standing, majors, gpa, gpa_type, stage)
select ('6b000000-0000-4000-8000-0000000000a' || n)::uuid, '6b000000-0000-4000-8000-0000000000c1',
       'Ivy', 'Bruin', 'pa' || n || '@ucla.test', 2048, 'freshman', 'Economics', 3.8, 'college', 'group_showcase'
  from generate_series(1, 4) n;
-- 1 at 0:00 for 30 minutes, 2 at 0:15, 3 at 0:30, all in three days. 4 was an hour ago.
insert into interview_slots (id, cycle_id, starts_at, minutes) values
  ('6b000000-0000-4000-8000-000000000051', '6b000000-0000-4000-8000-0000000000c1', now() + interval '3 days', 30),
  ('6b000000-0000-4000-8000-000000000052', '6b000000-0000-4000-8000-0000000000c1', now() + interval '3 days 15 minutes', 30),
  ('6b000000-0000-4000-8000-000000000053', '6b000000-0000-4000-8000-0000000000c1', now() + interval '3 days 30 minutes', 30),
  ('6b000000-0000-4000-8000-000000000054', '6b000000-0000-4000-8000-0000000000c1', now() - interval '1 hour', 30),
  ('6b000000-0000-4000-8000-000000000055', '6b000000-0000-4000-8000-0000000000c1', now() + interval '5 days', 30);
insert into interview_bookings (application_id, slot_id)
select ('6b000000-0000-4000-8000-0000000000a' || n)::uuid, ('6b000000-0000-4000-8000-00000000005' || n)::uuid
  from generate_series(1, 4) n;

-- Person p_u on applicant p_n's interview, thinking it is at slot p_slot.
create function pg_temp.pick(p_u int, p_n int, p_slot int, p_on boolean default true, p_self boolean default true)
returns text language plpgsql as $f$
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform public.set_interviewer(('6b000000-0000-4000-8000-0000000000a' || p_n)::uuid,
    ('6b000000-0000-4000-8000-00000000005' || p_slot)::uuid,
    ('6b000000-0000-4000-8000-00000000000' || p_u)::uuid, p_on, p_self);
  return 'ok';
exception when others then return sqlerrm;
end;
$f$;
create function pg_temp.who(p_n int) returns text language sql as $f$
  select coalesce(string_agg(right(user_id::text, 1), '' order by user_id), '') from interview_interviewers
   where application_id = ('6b000000-0000-4000-8000-0000000000a' || p_n)::uuid
$f$;

do $$
declare
  v text[];
begin
  v := array[pg_temp.pick(1, 1, 1), pg_temp.pick(1, 1, 1), pg_temp.pick(2, 1, 1), pg_temp.pick(3, 1, 1),
             pg_temp.pick(3, 1, 1, true, false)];
  if v <> array['ok', 'ok', 'ok', 'This interview already has all its interviewers.',
                'This interview already has all its interviewers.'] or pg_temp.who(1) <> '12' then
    raise exception '  [FAIL] P1: %', v;
  end if;
  raise notice '  [PASS] P1: a full interview takes nobody else';

  v := array[pg_temp.pick(1, 2, 2), pg_temp.pick(1, 3, 3), pg_temp.pick(3, 2, 2)];
  if v <> array['That overlaps another interview they are on.', 'ok', 'ok'] then
    raise exception '  [FAIL] P2: %', v;
  end if;
  raise notice '  [PASS] P2: no overlaps, back to back allowed';

  v := array[pg_temp.pick(2, 3, 5), pg_temp.pick(4, 3, 3, true, false)];
  if v <> array['This interview was moved or cancelled. Check the list again.', 'Only active staff can interview.'] then
    raise exception '  [FAIL] P3: %', v;
  end if;
  raise notice '  [PASS] P3: stale times and non-staff are refused';

  v := array[pg_temp.pick(1, 4, 4), pg_temp.pick(1, 4, 4, true, false), pg_temp.pick(1, 4, 4, false),
             pg_temp.pick(2, 4, 4, true, false), pg_temp.pick(2, 4, 4, false, false), pg_temp.pick(2, 1, 1, false)];
  if v <> array['This interview has already started. Ask an admin to change it.', 'ok',
                'This interview has already started. Ask an admin to change it.', 'ok', 'ok', 'ok']
     or pg_temp.who(4) <> '1' or pg_temp.who(1) <> '1' then
    raise exception '  [FAIL] P4: %', v;
  end if;
  raise notice '  [PASS] P4: members until it starts, admins any time';

  perform public.set_interview_booking_for_actor('6b000000-0000-4000-8000-0000000000a2',
    '6b000000-0000-4000-8000-000000000055', null, false);
  if pg_temp.who(2) <> '' or pg_temp.who(3) <> '1' then
    raise exception '  [FAIL] P5: moved: % %', pg_temp.who(2), pg_temp.who(3);
  end if;
  update applications set status = 'withdrawn' where id = '6b000000-0000-4000-8000-0000000000a3';
  if pg_temp.who(3) <> '' then raise exception '  [FAIL] P5: withdrawn: %', pg_temp.who(3); end if;
  raise notice '  [PASS] P5: a moved or cancelled interview has no interviewers';

  update public.users set is_active = false where id = '6b000000-0000-4000-8000-000000000001';
  if pg_temp.who(1) <> '' or pg_temp.who(4) <> '1' then
    raise exception '  [FAIL] P6: % %', pg_temp.who(1), pg_temp.who(4);
  end if;
  raise notice '  [PASS] P6: leaving the staff gives up only interviews to come';

  v := '{}';
  begin
    update cycles set interviewers_min = 3 where id = '6b000000-0000-4000-8000-0000000000c1';
  exception when check_violation then v := v || 'order'::text;
  end;
  begin
    update cycles set interviewers_max = 6 where id = '6b000000-0000-4000-8000-0000000000c1';
  exception when check_violation then v := v || 'most'::text;
  end;
  if v <> array['order', 'most'] then raise exception '  [FAIL] P7: %', v; end if;
  raise notice '  [PASS] P7: limits stay between 1 and 5';
end;
$$;

rollback;
