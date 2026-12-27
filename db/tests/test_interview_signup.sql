-- ===========================================================================
-- Interview sign-up: set_interview_booking_for_actor and its release trigger.
--
--   I1. Booking takes a place; the last one goes to one person only.
--   I2. Moving frees the old place, and booking the same time again is no change.
--   I3. The applicant's own rules: sign-up open, 24 hours' notice, not in the past.
--   I4. An admin is held to none of those, but still to the room's capacity.
--   I5. Only someone still in the final round can be booked, and only into their
--       own cycle's times.
--   I6. Withdrawing gives up an interview to come, not a past one.
--   I7. A booked time can't be deleted; deleting the cycle takes everything.
--   I8. A decision, not announced yet, changes nothing about booking.
-- ===========================================================================

begin;

insert into cycles (id, name, season, year, current_stage, current_phase, interviews_open, applications_open_at, applications_close_at)
values ('6a000000-0000-4000-8000-0000000000c1', 'Interviews', 'fall', 2046, 'group_showcase', 'setup', true, now() - interval '9 days', now()),
       ('6a000000-0000-4000-8000-0000000000c2', 'Other', 'winter', 2046, 'group_showcase', 'setup', true, now() - interval '9 days', now());
insert into applications (id, cycle_id, first_name, last_name, email, grad_year, standing, majors, gpa, gpa_type, stage)
select ('6a000000-0000-4000-8000-0000000000a' || n)::uuid, '6a000000-0000-4000-8000-0000000000c1',
       'Ivy', 'Bruin', 'int' || n || '@ucla.test', 2048, 'freshman', 'Economics', 3.8, 'college',
       case when n = 4 then 'coffee_chat' else 'group_showcase' end::stage
  from generate_series(1, 4) n;
-- 1: one place in three days. 2: two places in four days. 3: in two hours.
-- 4: an hour ago. 5: another cycle's.
insert into interview_slots (id, cycle_id, starts_at, minutes, capacity) values
  ('6a000000-0000-4000-8000-000000000051', '6a000000-0000-4000-8000-0000000000c1', now() + interval '3 days', 30, 1),
  ('6a000000-0000-4000-8000-000000000052', '6a000000-0000-4000-8000-0000000000c1', now() + interval '4 days', 30, 2),
  ('6a000000-0000-4000-8000-000000000053', '6a000000-0000-4000-8000-0000000000c1', now() + interval '2 hours', 30, 1),
  ('6a000000-0000-4000-8000-000000000054', '6a000000-0000-4000-8000-0000000000c1', now() - interval '1 hour', 30, 5),
  ('6a000000-0000-4000-8000-000000000055', '6a000000-0000-4000-8000-0000000000c2', now() + interval '3 days', 30, 1);

create function pg_temp.book(p_n int, p_slot int, p_self boolean) returns text language plpgsql as $f$
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform public.set_interview_booking_for_actor(
    ('6a000000-0000-4000-8000-0000000000a' || p_n)::uuid,
    case when p_slot > 0 then ('6a000000-0000-4000-8000-00000000005' || p_slot)::uuid end, null, p_self);
  return 'ok';
exception when others then return sqlerrm;
end;
$f$;
create function pg_temp.slot(p_n int) returns text language sql as $f$
  select right(slot_id::text, 1) from interview_bookings
   where application_id = ('6a000000-0000-4000-8000-0000000000a' || p_n)::uuid
$f$;

do $$
declare
  v text[];
begin
  v := array[pg_temp.book(1, 1, true), pg_temp.book(2, 1, true)];
  if v <> array['ok', 'That time was just taken. Pick another.'] or pg_temp.slot(1) <> '1' or pg_temp.slot(2) is not null then
    raise exception '  [FAIL] I1: %', v;
  end if;
  raise notice '  [PASS] I1: the last place goes to one person';

  v := array[pg_temp.book(1, 2, true), pg_temp.book(2, 1, true), pg_temp.book(2, 1, true)];
  if v <> array['ok', 'ok', 'ok'] or pg_temp.slot(1) <> '2' or pg_temp.slot(2) <> '1'
     or (select count(*) from application_events where application_id = '6a000000-0000-4000-8000-0000000000a2') <> 1 then
    raise exception '  [FAIL] I2: %', v;
  end if;
  raise notice '  [PASS] I2: moving frees the old place';

  -- 3 may take a time two hours off, then can neither move nor cancel it.
  v := array[pg_temp.book(3, 4, true), pg_temp.book(3, 3, true), pg_temp.book(3, 2, true), pg_temp.book(3, 0, true)];
  update cycles set interviews_open = false where id = '6a000000-0000-4000-8000-0000000000c1';
  v := v || pg_temp.book(1, 0, true);
  if v <> array['That time is no longer available. Pick another.', 'ok',
                'Your interview is less than 24 hours away. Contact us to change it.',
                'Your interview is less than 24 hours away. Contact us to change it.',
                'Interview sign-up is closed.'] then
    raise exception '  [FAIL] I3: %', v;
  end if;
  raise notice '  [PASS] I3: applicants keep to their own rules';

  v := array[pg_temp.book(3, 1, false), pg_temp.book(3, 4, false), pg_temp.book(1, 0, false), pg_temp.book(1, 0, false)];
  if v <> array['That time was just taken. Pick another.', 'ok', 'ok', 'ok']
     or pg_temp.slot(3) <> '4' or pg_temp.slot(1) is not null then
    raise exception '  [FAIL] I4: %', v;
  end if;
  raise notice '  [PASS] I4: an admin can change anything but the room';

  v := array[pg_temp.book(4, 2, false), pg_temp.book(1, 5, false)];
  update cycles set current_stage = 'coffee_chat' where id = '6a000000-0000-4000-8000-0000000000c1';
  v := v || pg_temp.book(1, 2, false);
  if v <> array['This applicant is not in the final round.', 'That time is no longer available. Pick another.',
                'Interviews can only be booked during the final round.'] then
    raise exception '  [FAIL] I5: %', v;
  end if;
  raise notice '  [PASS] I5: only final round applicants, in their own cycle';

  update applications set status = 'withdrawn' where id = '6a000000-0000-4000-8000-0000000000a2';
  update applications set status = 'withdrawn' where id = '6a000000-0000-4000-8000-0000000000a3';
  if pg_temp.slot(2) is not null or pg_temp.slot(3) is distinct from '4' then
    raise exception '  [FAIL] I6: % %', pg_temp.slot(2), pg_temp.slot(3);
  end if;
  raise notice '  [PASS] I6: leaving gives up only an interview to come';

  -- Through the function Deliberation calls, which moves them to 'decision' too.
  update cycles set current_stage = 'group_showcase' where id = '6a000000-0000-4000-8000-0000000000c1';
  update cycles set interviews_open = true where id = '6a000000-0000-4000-8000-0000000000c1';
  v := array[pg_temp.book(1, 2, true)];
  for i in 1..2 loop
    perform public.batch_set_candidate_status_for_actor(
      array['6a000000-0000-4000-8000-0000000000a1']::uuid[], (array['rejected', 'accepted'])[i]::application_status, null, null);
    v := v || array[(select stage::text from applications where id = '6a000000-0000-4000-8000-0000000000a1'), pg_temp.slot(1),
                    pg_temp.book(1, 1, true), pg_temp.book(1, 0, true), pg_temp.book(1, 2, true)];
  end loop;
  if v <> array['ok', 'decision', '2', 'ok', 'ok', 'ok', 'decision', '2', 'ok', 'ok', 'ok'] then
    raise exception '  [FAIL] I8: %', v;
  end if;
  raise notice '  [PASS] I8: a decision leaves the booking and the choice alone';

  v := '{}';
  begin
    delete from interview_slots where id = '6a000000-0000-4000-8000-000000000054';
  exception when foreign_key_violation then v := v || 'kept'::text;
  end;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform public.delete_cycle('6a000000-0000-4000-8000-0000000000c1');
  if v <> array['kept'] or (select count(*) from interview_slots) <> 1 or exists (select 1 from interview_bookings) then
    raise exception '  [FAIL] I7: %', v;
  end if;
  raise notice '  [PASS] I7: a booked time stays until its cycle goes';
end;
$$;

rollback;
