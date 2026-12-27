-- ===========================================================================
-- Groups by session.
--
--   D1. A session's draw takes only its own people, and keeps the pools apart.
--   D2. A pool of one or two is mixed in, together; three get their own group.
--   D3. A later session draws while an earlier one is being graded, numbering on.
--   D4. Drawn groups close the session to applicants, both ways; admins still move
--       people, and a group is left with its session.
--   D5. Moving someone to a group in another session signs them up for it, unless
--       it overlaps their interview.
--   D6. A host has one group per session.
--   D7. No-shows are cleared only from a session that has started and has someone
--       checked in.
--   D8. Missing a session and picking a make-up leaves the old group.
--   D9. A redraw is refused once someone has checked in, or while notes would go.
--  D10. The whole-round draw and reset are refused in a round with sessions.
--  D11. A group made by hand meets in its people's session.
-- ===========================================================================

begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('6d000000-0000-4000-8000-000000000001', 'sg.host@bruingroup.test', '{"first_name":"Sess","last_name":"Host"}');
update users set role = 'member' where id = '6d000000-0000-4000-8000-000000000001';
insert into cycles (id, name, season, year, current_stage, current_phase, coffee_chats_open, makeups_open, interviews_open, applications_open_at, applications_close_at)
values ('6d000000-0000-4000-8000-0000000000c1', 'Session groups', 'fall', 2049, 'coffee_chat', 'setup', true, true, true, now() - interval '9 days', now());
-- Sessions 1 (6 freshmen, 6 sophomores), 2 (8 and 2), 3 (3 and 5), 4 a make-up.
-- Nobody has picked 4. Applicants 31 and 32 have picked nothing.
insert into round_sessions (id, cycle_id, stage, is_makeup, starts_at, minutes, capacity)
select ('6d000000-0000-4000-8000-00000000005' || n)::uuid, '6d000000-0000-4000-8000-0000000000c1', 'coffee_chat', n = 4,
       now() + make_interval(days => n + 1), 60, 50
  from generate_series(1, 4) n;
insert into applications (id, cycle_id, first_name, last_name, email, grad_year, standing, majors, gpa, gpa_type, stage)
select ('6d000000-0000-4000-8000-0000000001' || lpad(n::text, 2, '0'))::uuid, '6d000000-0000-4000-8000-0000000000c1',
       'Sg', 'N' || n, 'sg' || n || '@ucla.test',
       case when soph then 2052 else 2053 end, case when soph then 'sophomore' else 'freshman' end::standing,
       'Economics', 3.8, 'college', 'coffee_chat'
  from (select n, n in (7,8,9,10,11,12, 21,22, 26,27,28,29,30, 32) soph from generate_series(1, 32) n) people;
insert into session_signups (application_id, stage, session_id)
select ('6d000000-0000-4000-8000-0000000001' || lpad(n::text, 2, '0'))::uuid, 'coffee_chat',
       ('6d000000-0000-4000-8000-00000000005' || case when n <= 12 then 1 when n <= 22 then 2 else 3 end)::uuid
  from generate_series(1, 30) n;

create function pg_temp.app(n int) returns uuid language sql immutable as
  $f$ select ('6d000000-0000-4000-8000-0000000001' || lpad(n::text, 2, '0'))::uuid $f$;
create function pg_temp.sess(n int) returns uuid language sql immutable as
  $f$ select ('6d000000-0000-4000-8000-00000000005' || n)::uuid $f$;
create function pg_temp.run(q text) returns text language plpgsql as $f$
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  execute q;
  return 'ok';
exception when others then return sqlerrm;
end;
$f$;
create function pg_temp.draw(n int, groups int default null, redraw boolean default false, notes boolean default false)
returns text language sql as $f$
  select pg_temp.run(format('select public.draw_session_groups(%L, %L, %L, %L)', pg_temp.sess(n), groups, redraw, notes))
$f$;
create function pg_temp.pick(a int, n int, self boolean) returns text language sql as $f$
  select pg_temp.run(format('select public.set_session_signup_for_actor(%L, %L, null, %L)', pg_temp.app(a), pg_temp.sess(n), self))
$f$;
create function pg_temp.move(a int, g uuid) returns text language sql as $f$
  select pg_temp.run(format('select public.move_pnm_group_member_for_actor(%L, %L, null)', pg_temp.app(a), g))
$f$;
-- "pool size" of each of a session's groups, in label order.
create function pg_temp.shape(n int) returns text language sql as $f$
  select string_agg(left(pool::text, 1) || size, ' ' order by label) from (
    select g.label, g.pool, count(m.*) size from pnm_groups g left join pnm_group_members m on m.group_id = g.id
     where g.session_id = pg_temp.sess(n) group by g.id) x
$f$;
create function pg_temp.group_of(a int) returns uuid language sql as
  $f$ select group_id from pnm_group_members where application_id = pg_temp.app(a) $f$;
-- How many are in groups: in session n, or in all with null.
create function pg_temp.seated(n int) returns text language sql as $f$
  select count(*)::text from pnm_group_members m join pnm_groups g on g.id = m.group_id
   where n is null or g.session_id = pg_temp.sess(n)
$f$;
create function pg_temp.session_of(a int) returns text language sql as
  $f$ select right(session_id::text, 1) from session_signups where application_id = pg_temp.app(a) $f$;
create function pg_temp.expect(p_name text, p_got text[], p_want text[]) returns void language plpgsql as $f$
begin
  if p_got is distinct from p_want then raise exception '  [FAIL] %: got % want %', p_name, p_got, p_want; end if;
  raise notice '  [PASS] %', p_name;
end;
$f$;

do $$
declare
  v    text[];
  c1   constant uuid := '6d000000-0000-4000-8000-0000000000c1';
  host constant uuid := '6d000000-0000-4000-8000-000000000001';
  g1   uuid;
  g2   uuid;
begin
  perform pg_temp.expect('D1: a session draws its own people, pools apart',
    array[pg_temp.draw(1, 4), pg_temp.shape(1), pg_temp.seated(null), pg_temp.draw(1)],
    array['ok', 'f3 f3 s3 s3', '12', 'everyone in this session is already in a group']);

  perform pg_temp.expect('D2: one or two are mixed in, three are not',
    array[pg_temp.draw(2, 2), pg_temp.shape(2), (pg_temp.group_of(21) = pg_temp.group_of(22))::text],
    array['ok', 'm5 f5', 'true']);

  update cycles set current_phase = 'grading' where id = c1;
  v := array[pg_temp.draw(3, 2), pg_temp.shape(3)];
  v := v || array[(select string_agg(substring(label from '\d+$'), ' ' order by label) from pnm_groups where session_id = pg_temp.sess(3))];
  update cycles set current_phase = 'deliberation' where id = c1;
  v := v || pg_temp.draw(3, 2, true);
  update cycles set current_phase = 'grading' where id = c1;
  perform pg_temp.expect('D3: a later session draws during grading', v,
    array['ok', 'f3 s5', '7 8', 'groups can only be drawn during the setup or grading phases']);

  perform pg_temp.expect('D4: drawn groups close the session to applicants',
    array[pg_temp.pick(1, 4, true), pg_temp.pick(31, 1, true),
          pg_temp.pick(1, 4, false), coalesce(pg_temp.group_of(1)::text, 'none'), pg_temp.session_of(1)],
    array['The groups for your session are set. Contact us to change it.',
          'The groups for that session are already set. Contact us to join it.', 'ok', 'none', '4']);

  g1 := pg_temp.group_of(2);
  g2 := pg_temp.group_of(13);
  insert into interview_slots (id, cycle_id, starts_at, minutes, capacity)
  select '6d000000-0000-4000-8000-000000000061', c1, starts_at, 30, 5 from round_sessions where id = pg_temp.sess(2);
  insert into interview_bookings (application_id, slot_id) values (pg_temp.app(3), '6d000000-0000-4000-8000-000000000061');
  perform pg_temp.expect('D5: a group brings its session with it',
    array[pg_temp.move(2, g2), pg_temp.session_of(2), pg_temp.move(31, g2), pg_temp.session_of(31),
          pg_temp.move(3, g2), pg_temp.session_of(3)],
    array['ok', '2', 'ok', '2', 'That session overlaps their interview.', '1']);

  perform pg_temp.run(format('select public.claim_pnm_group_for_actor(%L, %L)', x, host))
     from unnest(array[g1, g2, pg_temp.group_of(7)]) x;
  perform pg_temp.expect('D6: one hosted group per session',
    array[(select count(*)::text from pnm_group_hosts where member_id = host),
          (select count(distinct g.session_id)::text from pnm_group_hosts h join pnm_groups g on g.id = h.group_id where h.member_id = host)],
    array['2', '2']);

  -- Session 1 met an hour and a half ago. Someone in 2 was checked in early.
  update round_sessions set starts_at = now() - interval '90 minutes' where id = pg_temp.sess(1);
  update pnm_groups set scheduled_at = now() - interval '90 minutes' where session_id = pg_temp.sess(1);
  insert into round_attendance (cycle_id, application_id, stage) values (c1, pg_temp.app(13), 'coffee_chat');
  v := array[pg_temp.run(format('select public.clear_not_checked_in_pnm_members_for_actor(%L, %L, null)', c1, 'coffee_chat')),
             pg_temp.seated(1)];
  insert into round_attendance (cycle_id, application_id, stage) values (c1, pg_temp.app(7), 'coffee_chat');
  -- 4 still sits in their group while they pick a make-up.
  v := v || array[pg_temp.pick(4, 4, true), coalesce(pg_temp.group_of(4)::text, 'none'), pg_temp.session_of(4)];
  perform pg_temp.expect('D8: a no-show who picks a make-up leaves the old group', v[3:5], array['ok', 'none', '4']);
  v := v[1:2] || array[pg_temp.run(format('select public.clear_not_checked_in_pnm_members_for_actor(%L, %L, null)', c1, 'coffee_chat')),
                  pg_temp.seated(1),
                  (pg_temp.seated(2)::int + pg_temp.seated(3)::int)::text];
  -- Ten were left in session 1, and all twenty in the others are not due yet.
  perform pg_temp.expect('D7: only a session under way has no-shows', v, array['ok', '10', 'ok', '1', '20']);

  insert into pnm_group_notes (group_id, author_id, notes) values (pg_temp.group_of(23), host, 'Quiet');
  perform pg_temp.expect('D9: a redraw is refused after check-in, and asks about notes',
    array[pg_temp.draw(2, 2, true), pg_temp.draw(3, 2, true), pg_temp.draw(3, 3, true, true), pg_temp.shape(3)],
    array['Someone in this session has checked in, so its groups can''t be redrawn. Move people instead.',
          'These groups have 1 group note, which would be deleted with them.', 'ok', 'f3 s3 s2']);

  update cycles set current_phase = 'setup' where id = c1;
  perform pg_temp.expect('D10: no whole-round draw or reset beside sessions',
    array[pg_temp.run(format('select public.draw_pnm_groups(%L, %L)', c1, 'coffee_chat')),
          pg_temp.run(format('select public.reset_pnm_groups(%L, %L)', c1, 'coffee_chat'))],
    array['This round runs in sessions. Draw each session''s groups.',
          'This round runs in sessions. Redraw one session''s groups at a time.']);

  -- 1 and 4 are in the make-up; 32 has picked nothing; 5 is in session 1, in no group.
  v := array[pg_temp.run(format('select public.create_pnm_group_for_actor(%L, %L, %L, null)', c1, 'coffee_chat', array[pg_temp.app(1), pg_temp.app(5)])),
             pg_temp.run(format('select public.create_pnm_group_for_actor(%L, %L, %L, null)', c1, 'coffee_chat', array[pg_temp.app(1), pg_temp.app(4), pg_temp.app(32)])),
             pg_temp.session_of(32)];
  v := v || (select label || is_makeup || (scheduled_at is not null) from pnm_groups where session_id = pg_temp.sess(4));
  perform pg_temp.expect('D11: a hand-made group meets in its people''s session', v,
    array['they signed up for different sessions', 'ok', '4', 'Coffee Chat Make-up 1truetrue']);
end;
$$;

rollback;
