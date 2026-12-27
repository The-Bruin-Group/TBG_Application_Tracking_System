-- ===========================================================================
-- A person's session and group stay in step.
--
--   K1. Withdrawing gives up a session to come and its group, with the hosts'
--       assignments; coming back starts with neither. Being rejected gives up
--       only the group: they aren't told yet, and would see the session go.
--   K2. One that has happened keeps both.
--   K3. Picking a session leaves a group that has none, so its draw seats them;
--       joining a group with no session leaves a session to come.
--   K4. A group can't overfill its session. A swap between full ones still works.
--   K5. Where a round has sessions, a hand-made group needs one, and one that is
--       over takes only people who came.
--   K6. Clearing no-shows leaves a group with no session alone until someone in
--       it checks in; a round without sessions is cleared as before.
-- ===========================================================================

begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('6e000000-0000-4000-8000-000000000001', 'gs.host@bruingroup.test', '{"first_name":"Sync","last_name":"Host"}');
update users set role = 'member' where id = '6e000000-0000-4000-8000-000000000001';
insert into cycles (id, name, season, year, current_stage, current_phase, coffee_chats_open, makeups_open, applications_open_at, applications_close_at)
values ('6e000000-0000-4000-8000-0000000000c1', 'Session sync', 'fall', 2049, 'coffee_chat', 'setup', true, true, now() - interval '9 days', now());
-- Sessions 1 and 2 hold four people each and are full; 3 has room and is empty.
insert into round_sessions (id, cycle_id, stage, starts_at, minutes, capacity)
select ('6e000000-0000-4000-8000-00000000005' || n)::uuid, '6e000000-0000-4000-8000-0000000000c1', 'coffee_chat',
       now() + make_interval(days => n + 1), 60, case when n = 3 then 20 else 4 end
  from generate_series(1, 3) n;
insert into applications (id, cycle_id, first_name, last_name, email, grad_year, standing, majors, gpa, gpa_type, stage)
select ('6e000000-0000-4000-8000-0000000001' || lpad(n::text, 2, '0'))::uuid, '6e000000-0000-4000-8000-0000000000c1',
       'Gs', 'N' || n, 'gs' || n || '@ucla.test', 2053, 'freshman', 'Economics', 3.8, 'college', 'coffee_chat'
  from generate_series(1, 16) n;
insert into session_signups (application_id, stage, session_id)
select ('6e000000-0000-4000-8000-0000000001' || lpad(n::text, 2, '0'))::uuid, 'coffee_chat',
       ('6e000000-0000-4000-8000-00000000005' || case when n <= 4 then 1 else 2 end)::uuid
  from generate_series(1, 8) n;

create function pg_temp.app(n int) returns uuid language sql immutable as
  $f$ select ('6e000000-0000-4000-8000-0000000001' || lpad(n::text, 2, '0'))::uuid $f$;
create function pg_temp.sess(n int) returns uuid language sql immutable as
  $f$ select ('6e000000-0000-4000-8000-00000000005' || n)::uuid $f$;
create function pg_temp.run(q text) returns text language plpgsql as $f$
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  execute q;
  return 'ok';
exception when others then return sqlerrm;
end;
$f$;
create function pg_temp.draw(n int) returns text language sql as
  $f$ select pg_temp.run(format('select public.draw_session_groups(%L, 1)', pg_temp.sess(n))) $f$;
create function pg_temp.pick(a int, n int) returns text language sql as $f$
  select pg_temp.run(format('select public.set_session_signup_for_actor(%L, %L, null, true)', pg_temp.app(a), pg_temp.sess(n)))
$f$;
create function pg_temp.move(a int, g uuid) returns text language sql as
  $f$ select pg_temp.run(format('select public.move_pnm_group_member_for_actor(%L, %L, null)', pg_temp.app(a), g)) $f$;
create function pg_temp.hand(variadic people int[]) returns text language sql as $f$
  select pg_temp.run(format('select public.create_pnm_group_for_actor(%L, %L, %L, null)', '6e000000-0000-4000-8000-0000000000c1',
                            'coffee_chat', (select array_agg(pg_temp.app(x)) from unnest(people) x)))
$f$;
create function pg_temp.clear_no_shows() returns text language sql as $f$
  select pg_temp.run(format('select public.clear_not_checked_in_pnm_members_for_actor(%L, %L, null)', '6e000000-0000-4000-8000-0000000000c1', 'coffee_chat'))
$f$;
create function pg_temp.group_of(a int) returns uuid language sql as
  $f$ select group_id from pnm_group_members where application_id = pg_temp.app(a) $f$;
-- "session signed up for / session of their group"; "-" for no sign-up or group,
-- "none" for a group with no session.
create function pg_temp.at(a int) returns text language sql as $f$
  select coalesce((select right(session_id::text, 1) from session_signups where application_id = pg_temp.app(a)), '-') || '/' ||
         coalesce((select coalesce(right(g.session_id::text, 1), 'none') from pnm_group_members m
                     join pnm_groups g on g.id = m.group_id where m.application_id = pg_temp.app(a)), '-')
$f$;
create function pg_temp.expect(p_name text, p_got text[], p_want text[]) returns void language plpgsql as $f$
begin
  if p_got is distinct from p_want then raise exception '  [FAIL] %: got % want %', p_name, p_got, p_want; end if;
  raise notice '  [PASS] %', p_name;
end;
$f$;

do $$
declare
  v    text[];
  c1   constant uuid := '6e000000-0000-4000-8000-0000000000c1';
  host constant uuid := '6e000000-0000-4000-8000-000000000001';
  bare constant uuid := '6e000000-0000-4000-8000-000000000071';
  g1   uuid;
  g2   uuid;
begin
  -- A group with no session, as made before the round had any.
  insert into pnm_groups (id, cycle_id, stage, label, pool, capacity) values (bare, c1, 'coffee_chat', 'Coffee Chat Group 90', 'freshman', 5);
  insert into pnm_group_members (group_id, stage, application_id) select bare, 'coffee_chat', pg_temp.app(n) from unnest(array[14, 15, 16]) n;

  perform pg_temp.expect('setup: two full sessions drawn', array[pg_temp.draw(1), pg_temp.draw(2), pg_temp.at(1), pg_temp.at(5)],
    array['ok', 'ok', '1/1', '2/2']);
  g1 := pg_temp.group_of(1);
  g2 := pg_temp.group_of(5);
  perform pg_temp.run(format('select public.claim_pnm_group_for_actor(%L, %L)', g1, host));

  perform pg_temp.expect('K4: a group can''t overfill its session; a swap still works',
    array[pg_temp.move(9, g1), pg_temp.at(9), pg_temp.move(5, g1), pg_temp.at(5),
          pg_temp.run(format('select public.swap_pnm_group_members_for_actor(%L, %L, %L, null)', pg_temp.app(4), pg_temp.app(8), 'coffee_chat')),
          pg_temp.at(4), pg_temp.at(8)],
    array['That session is full. Add spots to it on the Sessions page first.', '-/-',
          'That session is full. Add spots to it on the Sessions page first.', '2/2', 'ok', '2/2', '1/1']);

  v := array[(select count(*)::text from review_assignments where application_id = pg_temp.app(1))];
  update applications set status = 'withdrawn' where id = pg_temp.app(1);
  update applications set status = 'rejected' where id = pg_temp.app(2);
  v := v || array[pg_temp.at(1), pg_temp.at(2), (select count(*)::text from review_assignments where application_id = pg_temp.app(1))];
  update applications set status = 'in_progress' where id in (pg_temp.app(1), pg_temp.app(2));
  v := v || array[pg_temp.at(1), pg_temp.pick(1, 3), pg_temp.draw(3), pg_temp.at(1), pg_temp.move(9, g1), pg_temp.at(9)];
  perform pg_temp.expect('K1: leaving the round gives up the session and its group', v,
    array['1', '-/-', '1/-', '0', '-/-', 'ok', 'ok', '3/3', 'ok', '1/1']);

  delete from pnm_groups where session_id = pg_temp.sess(3);
  v := array[pg_temp.at(14), pg_temp.pick(14, 3), pg_temp.at(14), pg_temp.draw(3), pg_temp.at(14)];
  v := v || array[pg_temp.pick(10, 3)];
  delete from pnm_groups where session_id = pg_temp.sess(3);
  v := v || array[pg_temp.pick(10, 3), pg_temp.move(10, bare), pg_temp.at(10)];
  perform pg_temp.expect('K3: a session and a group with none give way to each other', v,
    array['-/none', 'ok', '3/-', 'ok', '3/3', 'The groups for that session are already set. Contact us to join it.',
          'ok', 'ok', '-/none']);

  perform pg_temp.expect('K5: a hand-made group needs a session',
    array[pg_temp.hand(11, 12), pg_temp.run(format('select public.set_session_signup_for_actor(%L, %L, null, false)', pg_temp.app(11), pg_temp.sess(3))),
          pg_temp.hand(11, 12), pg_temp.at(12)],
    array['Nobody selected has a session yet. Place one of them on the Sessions page first.', 'ok', 'ok', '3/3']);

  -- Session 1 is over: 3 came, and 8 and 9 did not.
  update round_sessions set starts_at = now() - interval '2 hours' where id = pg_temp.sess(1);
  update pnm_groups set scheduled_at = now() - interval '2 hours' where session_id = pg_temp.sess(1);
  insert into round_attendance (cycle_id, application_id, stage) values (c1, pg_temp.app(3), 'coffee_chat');
  v := array[pg_temp.clear_no_shows(), pg_temp.at(3), pg_temp.at(8), pg_temp.at(15)];
  insert into round_attendance (cycle_id, application_id, stage) values (c1, pg_temp.app(15), 'coffee_chat');
  v := v || array[pg_temp.clear_no_shows(), pg_temp.at(15), pg_temp.at(16)];
  perform pg_temp.expect('K6: a group with no session waits for someone in it', v,
    array['ok', '1/1', '1/-', '-/none', 'ok', '-/none', '-/-']);

  v := array[pg_temp.hand(8, 9)];
  insert into round_attendance (cycle_id, application_id, stage) values (c1, pg_temp.app(8), 'coffee_chat');
  v := v || array[pg_temp.hand(8, 9), pg_temp.hand(8), pg_temp.at(8)];
  perform pg_temp.expect('K5: a session that is over takes only people who came', v,
    array['That session is over. Check in whoever came, and move the rest to a later one on the Sessions page.',
          'That session is over. Check in whoever came, and move the rest to a later one on the Sessions page.', 'ok', '1/1']);

  update applications set status = 'rejected' where id = pg_temp.app(3);
  perform pg_temp.expect('K2: a session that happened keeps its group', array[pg_temp.at(3)], array['1/1']);

  -- The same round with no regular sessions.
  delete from pnm_groups where session_id is not null;
  delete from session_signups;
  delete from round_sessions;
  perform pg_temp.move(13, bare);
  delete from round_attendance where application_id in (pg_temp.app(15), pg_temp.app(10));
  perform pg_temp.expect('K6: a round without sessions is cleared as before',
    array[pg_temp.hand(11, 12), pg_temp.at(11), pg_temp.clear_no_shows(), pg_temp.at(11), pg_temp.at(13)],
    array['ok', '-/none', 'ok', '-/-', '-/-']);
end;
$$;

rollback;
