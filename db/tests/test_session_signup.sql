-- ===========================================================================
-- Session sign-up: who may pick, move or drop which session, and when.
--
--   G1. Any number of people can pick a session, make-ups and showcases too. A
--       size left from when sessions had one means nothing.
--   G2. Regular and make-up are one choice: taking one gives up the other.
--   G3. Each kind opens on its own, and within 24 hours only an admin can change it.
--   G4. Missing a regular session leaves the make-ups, and only those; checking
--       in, or missing a make-up, leaves nothing.
--   G5. Only sessions of the applicant's own round and cycle.
--   G6. A session and an interview can't overlap, whichever comes second.
--   G7. Leaving the round gives up only a session to come.
--   G8. A picked session can't be deleted, but goes with its cycle.
--   G9. A decision, not announced yet, changes nothing about signing up.
-- ===========================================================================

begin;

insert into cycles (id, name, season, year, current_stage, current_phase, coffee_chats_open, makeups_open, showcases_open, interviews_open, applications_open_at, applications_close_at)
values ('6c000000-0000-4000-8000-0000000000c1', 'Sessions', 'fall', 2048, 'coffee_chat', 'setup', true, true, true, true, now() - interval '9 days', now()),
       ('6c000000-0000-4000-8000-0000000000c2', 'Other', 'winter', 2048, 'coffee_chat', 'setup', true, true, true, true, now() - interval '9 days', now());
insert into applications (id, cycle_id, first_name, last_name, email, grad_year, standing, majors, gpa, gpa_type, stage)
select ('6c000000-0000-4000-8000-0000000000a' || n)::uuid, '6c000000-0000-4000-8000-0000000000c1',
       'Sess', 'Bruin', 'sess' || n || '@ucla.test', 2050, 'freshman', 'Economics', 3.8, 'college', 'coffee_chat'
  from generate_series(1, 6) n;
-- 1: in three days. 2: in four days. 3: make-up in five days. 4: over.
-- 5: in two hours. 6: showcase in three days. 7: another cycle's. 8: make-up, over.
-- 1, 3 and 6 have an old size of one.
insert into round_sessions (id, cycle_id, stage, is_makeup, starts_at, minutes, capacity)
select ('6c000000-0000-4000-8000-00000000005' || n)::uuid, ('6c000000-0000-4000-8000-0000000000c' || c)::uuid,
       stage::stage, makeup, now() + gap, 60, cap
  from (values (1, 1, 'coffee_chat', false, interval '3 days', 1), (2, 1, 'coffee_chat', false, '4 days', null),
               (3, 1, 'coffee_chat', true, '5 days', 1), (4, 1, 'coffee_chat', false, '-2 hours', null),
               (5, 1, 'coffee_chat', false, '2 hours', null), (6, 1, 'group_showcase', false, '3 days', 1),
               (7, 2, 'coffee_chat', false, '3 days', null), (8, 1, 'coffee_chat', true, '-3 hours', null)
       ) t(n, c, stage, makeup, gap, cap);
insert into interview_slots (id, cycle_id, starts_at, minutes, capacity) values
  ('6c000000-0000-4000-8000-000000000061', '6c000000-0000-4000-8000-0000000000c1', now() + interval '3 days 30 minutes', 30, 9),
  ('6c000000-0000-4000-8000-000000000062', '6c000000-0000-4000-8000-0000000000c1', now() + interval '3 days 60 minutes', 30, 9);

create function pg_temp.pick(p_n int, p_session int, p_self boolean) returns text language plpgsql as $f$
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform public.set_session_signup_for_actor(
    ('6c000000-0000-4000-8000-0000000000a' || p_n)::uuid,
    case when p_session > 0 then ('6c000000-0000-4000-8000-00000000005' || p_session)::uuid end, null, p_self);
  return 'ok';
exception when others then return sqlerrm;
end;
$f$;
create function pg_temp.interview(p_n int, p_slot int) returns text language plpgsql as $f$
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform public.set_interview_booking_for_actor(
    ('6c000000-0000-4000-8000-0000000000a' || p_n)::uuid,
    case when p_slot > 0 then ('6c000000-0000-4000-8000-00000000006' || p_slot)::uuid end, null, true);
  return 'ok';
exception when others then return sqlerrm;
end;
$f$;
-- The sessions someone holds, "" for none.
create function pg_temp.held(p_n int) returns text language sql as $f$
  select coalesce(string_agg(right(session_id::text, 1), ',' order by stage), '') from session_signups
   where application_id = ('6c000000-0000-4000-8000-0000000000a' || p_n)::uuid
$f$;
create function pg_temp.expect(p_name text, p_got text[], p_want text[]) returns void language plpgsql as $f$
begin
  if p_got is distinct from p_want then
    raise exception '  [FAIL] %: got % want %', p_name, p_got, p_want;
  end if;
  raise notice '  [PASS] %', p_name;
end;
$f$;

do $$
declare
  v text[];
  v_closed constant text := 'Sign-up is closed.';
  v_locked constant text := 'Your session is less than 24 hours away. Contact us to change it.';
  c1 constant uuid := '6c000000-0000-4000-8000-0000000000c1';
begin
  perform pg_temp.expect('G1: any number can pick a session',
    array[pg_temp.pick(1, 1, true), pg_temp.pick(2, 1, true), pg_temp.pick(3, 1, false), pg_temp.held(1), pg_temp.held(2), pg_temp.held(3),
          pg_temp.pick(3, 0, false), pg_temp.pick(4, 3, true), pg_temp.pick(5, 3, true), pg_temp.held(4), pg_temp.held(5),
          pg_temp.pick(4, 0, true), pg_temp.pick(5, 0, true)],
    array['ok', 'ok', 'ok', '1', '1', '1', 'ok', 'ok', 'ok', '3', '3', 'ok', 'ok']);

  perform pg_temp.expect('G2: regular and make-up are one choice',
    array[pg_temp.pick(1, 3, true), pg_temp.held(1), pg_temp.pick(2, 1, true), pg_temp.pick(1, 2, true), pg_temp.held(1),
          pg_temp.pick(1, 0, true), pg_temp.held(1)],
    array['ok', '3', 'ok', 'ok', '2', 'ok', '']);

  update cycles set coffee_chats_open = false where id = c1;
  v := array[pg_temp.pick(1, 2, true), pg_temp.pick(1, 3, true), pg_temp.pick(2, 3, true)];
  update cycles set coffee_chats_open = true, makeups_open = false where id = c1;
  v := v || array[pg_temp.pick(3, 3, true), pg_temp.pick(3, 4, true), pg_temp.pick(3, 5, true), pg_temp.pick(3, 2, true),
                  pg_temp.pick(3, 0, true), pg_temp.pick(3, 2, false)];
  update cycles set makeups_open = true where id = c1;
  perform pg_temp.expect('G3: open by kind, locked within 24 hours', v,
    array[v_closed, 'ok', 'Sign-up is closed. Contact us to change your session.',
          v_closed, 'That session is no longer available. Pick another.', 'ok', v_locked, v_locked, 'ok']);

  v := array[pg_temp.pick(4, 4, false), pg_temp.pick(4, 2, true), pg_temp.pick(4, 0, true), pg_temp.pick(4, 3, true),
             pg_temp.pick(5, 8, false), pg_temp.pick(5, 3, true), pg_temp.pick(6, 4, false)];
  insert into round_attendance (cycle_id, application_id, stage)
  values (c1, '6c000000-0000-4000-8000-0000000000a6', 'coffee_chat');
  v := v || pg_temp.pick(6, 3, true);
  perform pg_temp.expect('G4: a missed session leaves only the make-ups', v,
    array['ok', 'You missed your session. Pick a make-up instead.', 'That session is over. Pick a make-up instead.', 'ok',
          'ok', v_locked, 'ok', 'You have already checked in for this round.']);

  v := array[pg_temp.pick(1, 6, false), pg_temp.pick(1, 7, false)];
  perform pg_temp.expect('G5: only sessions of their own round', v,
    array['That session is no longer available. Pick another.', 'That session is no longer available. Pick another.']);

  -- Advanced to the showcase while the cycle is still on coffee chats.
  update applications set stage = 'group_showcase' where id = '6c000000-0000-4000-8000-0000000000a1';
  perform pg_temp.expect('G9: advanced early, they still have their coffee chat to change',
    array[pg_temp.held(1), pg_temp.pick(1, 2, true), pg_temp.held(1), pg_temp.pick(1, 3, true), pg_temp.held(1)],
    array['3', 'ok', '2', 'ok', '3']);

  update applications set stage = 'group_showcase' where id = '6c000000-0000-4000-8000-0000000000a3';
  update cycles set current_stage = 'group_showcase' where id = c1;
  perform pg_temp.expect('G6: sessions and interviews can''t overlap',
    array[pg_temp.pick(1, 6, true), pg_temp.interview(1, 1), pg_temp.interview(1, 2),
          pg_temp.interview(3, 1), pg_temp.pick(3, 6, true), pg_temp.interview(3, 0), pg_temp.pick(3, 6, true)],
    array['ok', 'That overlaps another session. Pick another time.', 'ok',
          'ok', 'That overlaps the interview. Pick another time.', 'ok', 'ok']);

  perform pg_temp.expect('G5: nobody left behind in an earlier round',
    array[pg_temp.pick(2, 6, false)], array['This applicant is not in a round with sessions.']);

  -- Through the function Deliberation calls, which moves them to 'decision' too.
  v := '{}';
  for i in 1..2 loop
    perform public.batch_set_candidate_status_for_actor(
      array['6c000000-0000-4000-8000-0000000000a3']::uuid[], (array['rejected', 'accepted'])[i]::application_status, null, null);
    v := v || array[(select stage::text from applications where id = '6c000000-0000-4000-8000-0000000000a3'),
                    pg_temp.held(3), pg_temp.pick(3, 0, true), pg_temp.pick(3, 6, true)];
  end loop;
  perform pg_temp.expect('G9: a decision leaves the session and the choice alone', v,
    array['decision', '2,6', 'ok', 'ok', 'decision', '2,6', 'ok', 'ok']);

  -- 1 holds a make-up and a showcase, 6 a session that is over.
  update applications set stage = 'coffee_chat' where id = '6c000000-0000-4000-8000-0000000000a1';
  update applications set status = 'withdrawn' where id in ('6c000000-0000-4000-8000-0000000000a4', '6c000000-0000-4000-8000-0000000000a6');
  perform pg_temp.expect('G7: leaving gives up only a session to come',
    array[pg_temp.held(1), pg_temp.held(4), pg_temp.held(6)], array['3', '', '4']);

  v := '{}';
  begin
    delete from round_sessions where id = '6c000000-0000-4000-8000-000000000053';
  exception when foreign_key_violation then v := v || 'kept'::text;
  end;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform public.delete_cycle(c1);
  perform pg_temp.expect('G8: a picked session stays until its cycle goes',
    v || array[(select count(*)::text from round_sessions), (select count(*)::text from session_signups)],
    array['kept', '1', '0']);
end;
$$;

rollback;
