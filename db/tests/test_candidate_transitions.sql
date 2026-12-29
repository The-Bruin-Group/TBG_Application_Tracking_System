-- ===========================================================================
-- The Bruin Group ATS — candidate transition verification
-- File: db/tests/test_candidate_transitions.sql
--
-- apply_candidate_transition records who made each change in
-- application_events. Under the Worker's service key auth.uid() is empty, so
-- the actor is now a parameter (migration 20260911180000).
--   T1. advance_for_actor moves the candidates and records the actor.
--   T2. status_for_actor records the actor and its note.
--   T3. reset_for_actor records the actor; an unknown id returns false.
--   T4. The *_for_actor functions refuse a non-service caller.
--   T5. A member calling the core directly changes nothing: no client role
--       has EXECUTE on it, and it is SECURITY INVOKER besides.
--   T6. The auth.uid() wrappers are gone (stage 3); _for_actor records the
--       admin it is given.
--   T7. A withdrawal (status_for_actor, 'withdrawn') keeps the round — even
--       group_showcase, which a decision would move to 'decision'.
--   T8. An advance from a round the candidate has left changes nothing.
--   T9. In a batch, only those still in the round move, and the count says so;
--       final_round counts as the group_showcase cohort.
--  T10. Advancing or deciding a withdrawn candidate changes nothing.
--  T11. A reset refuses a withdrawn candidate (PT409) until it is confirmed.
-- ===========================================================================

begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('c7000000-0000-4000-8000-000000000001', 'tr.admin@bruingroup.org',  '{"first_name":"TR","last_name":"Admin"}'),
  ('c7000000-0000-4000-8000-000000000002', 'tr.member@bruingroup.org', '{"first_name":"TR","last_name":"Member"}');

-- Staff roles are granted by promotion after signup (no allowlist).
update public.users set role = 'admin' where email = 'tr.admin@bruingroup.org';
update public.users set role = 'member' where email = 'tr.member@bruingroup.org';

insert into cycles (id, name, season, year, current_stage, current_phase,
                    applications_open_at, applications_close_at)
values ('c7000000-0000-4000-8000-0000000000c1', 'Transition Cycle', 'fall', 2036, 'application', 'deliberation',
        now() - interval '9 days', now() - interval '2 days');

insert into applications (id, cycle_id, first_name, last_name, email, grad_year, standing, cohort, pool, majors, gpa, gpa_type)
values
  ('c7000000-0000-4000-8000-0000000000a1', 'c7000000-0000-4000-8000-0000000000c1', 'Tia', 'One', 'tia@tr.test',
   2039, 'freshman', 'freshman', 'freshman', 'Econ', 3.7, 'high_school'),
  ('c7000000-0000-4000-8000-0000000000a2', 'c7000000-0000-4000-8000-0000000000c1', 'Tom', 'Two', 'tom@tr.test',
   2039, 'freshman', 'freshman', 'freshman', 'Econ', 3.7, 'high_school');

-- The suite's helpers live in their own schema: since stage 4a client roles
-- have no USAGE on public, and the suite calls these while acting as one.
create schema ats_test;
grant usage on schema ats_test to anon, authenticated, service_role;

create or replace function ats_test._test_as(p_role text, p_user uuid default null)
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims',
    jsonb_strip_nulls(jsonb_build_object('sub', p_user::text, 'role', p_role))::text, true);
  perform set_config('role', p_role, true);
end;
$$;

create or replace function ats_test._test_reset()
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'postgres', true);
end;
$$;

-- New functions aren't executable by client roles (stage 3b's default privileges).
grant execute on function ats_test._test_as(text, uuid), ats_test._test_reset() to public;

do $$
declare
  v_admin  uuid := 'c7000000-0000-4000-8000-000000000001';
  v_member uuid := 'c7000000-0000-4000-8000-000000000002';
  v_a1     uuid := 'c7000000-0000-4000-8000-0000000000a1';
  v_a2     uuid := 'c7000000-0000-4000-8000-0000000000a2';
  v_int    integer;
  v_bool   boolean;
  v_state  text;
  v_tests  int := 0;
  v_passed int := 0;
begin
  raise notice '=======================================================';
  raise notice 'Candidate transitions suite';
  raise notice '=======================================================';

  -- T1
  v_tests := v_tests + 1;
  perform ats_test._test_as('service_role');
  v_int := public.batch_advance_candidates_for_actor(array[v_a1, v_a2], 'coffee_chat', v_admin);
  perform ats_test._test_reset();
  if v_int = 2
     and (select count(*) from applications where id in (v_a1, v_a2) and stage = 'coffee_chat') = 2
     and (select count(*) from application_events
           where application_id in (v_a1, v_a2) and actor_id = v_admin and to_stage = 'coffee_chat') = 2 then
    v_passed := v_passed + 1; raise notice '  [PASS] T1: advance moves both candidates and records the actor';
  else
    raise exception '  [FAIL] T1: returned %', v_int;
  end if;

  -- T2
  v_tests := v_tests + 1;
  perform ats_test._test_as('service_role');
  v_int := public.batch_set_candidate_status_for_actor(array[v_a2], 'rejected', 'Did not advance', v_admin);
  perform ats_test._test_reset();
  if v_int = 1
     and (select status from applications where id = v_a2) = 'rejected'
     and exists (select 1 from application_events
                  where application_id = v_a2 and actor_id = v_admin and note = 'Did not advance') then
    v_passed := v_passed + 1; raise notice '  [PASS] T2: status records the actor and the note';
  else
    raise exception '  [FAIL] T2: returned %', v_int;
  end if;

  -- T3
  v_tests := v_tests + 1;
  perform ats_test._test_as('service_role');
  v_bool := public.reset_candidate_stage_status_for_actor(v_a2, 'coffee_chat', v_admin);
  if v_bool then
    v_bool := not public.reset_candidate_stage_status_for_actor('c7000000-0000-4000-8000-0000000000ff', 'coffee_chat', v_admin);
  end if;
  perform ats_test._test_reset();
  if v_bool
     and (select status from applications where id = v_a2) = 'in_progress'
     and exists (select 1 from application_events
                  where application_id = v_a2 and actor_id = v_admin and note like 'Deliberation RPC: reset to%') then
    v_passed := v_passed + 1; raise notice '  [PASS] T3: reset records the actor; an unknown id returns false';
  else
    raise exception '  [FAIL] T3';
  end if;

  -- T4
  v_tests := v_tests + 1; v_state := null;
  perform ats_test._test_as('authenticated', v_admin);
  begin
    perform public.batch_advance_candidates_for_actor(array[v_a1], 'group_showcase', v_admin);
  exception when others then v_state := sqlstate;
  end;
  perform ats_test._test_reset();
  if v_state = '42501' and (select stage from applications where id = v_a1) = 'coffee_chat' then
    v_passed := v_passed + 1; raise notice '  [PASS] T4: *_for_actor refuses a non-service caller, even an admin';
  else
    raise exception '  [FAIL] T4: sqlstate=%', v_state;
  end if;

  -- T5
  v_tests := v_tests + 1; v_state := null;
  perform ats_test._test_as('authenticated', v_member);
  begin
    v_int := public.apply_candidate_transition(array[v_a1], 'decision', 'accepted', 'forged', v_admin, null, false, null, null);
  exception when others then v_state := sqlstate;
  end;
  perform ats_test._test_reset();
  if (select status from applications where id = v_a1) = 'in_progress'
     and not exists (select 1 from application_events where note = 'forged') then
    v_passed := v_passed + 1;
    raise notice '  [PASS] T5: a member calling the core directly changes nothing (%)', coalesce(v_state, 'no rows');
  else
    raise exception '  [FAIL] T5: a member''s direct core call changed an application';
  end if;

  -- T6
  v_tests := v_tests + 1;
  -- The auth.uid() wrappers were dropped in stage 3; _for_actor is the only way in.
  perform ats_test._test_as('service_role');
  v_int := public.batch_advance_candidates_for_actor(array[v_a1], 'group_showcase', v_admin);
  perform ats_test._test_reset();
  if v_int = 1
     and to_regprocedure('batch_advance_candidates(uuid[], stage)') is null
     and to_regprocedure('batch_set_candidate_status(uuid[], application_status, text)') is null
     and to_regprocedure('reset_candidate_stage_status(uuid, stage)') is null
     and exists (select 1 from application_events
                  where application_id = v_a1 and actor_id = v_admin and to_stage = 'group_showcase') then
    v_passed := v_passed + 1; raise notice '  [PASS] T6: the auth.uid() wrappers are gone; _for_actor records the admin it is given';
  else
    raise exception '  [FAIL] T6: returned %', v_int;
  end if;

  -- T7 (a1 is at group_showcase after T6)
  v_tests := v_tests + 1;
  perform ats_test._test_as('service_role');
  v_int := public.batch_set_candidate_status_for_actor(array[v_a1], 'withdrawn', 'Took another offer', v_member);
  perform ats_test._test_reset();
  if v_int = 1
     and (select stage::text || '/' || status::text from applications where id = v_a1) = 'group_showcase/withdrawn'
     and exists (select 1 from application_events
                  where application_id = v_a1 and actor_id = v_member and note = 'Took another offer'
                    and from_stage = 'group_showcase' and to_stage = 'group_showcase'
                    and to_status = 'withdrawn') then
    v_passed := v_passed + 1; raise notice '  [PASS] T7: a withdrawal keeps the round and records the actor and reason';
  else
    raise exception '  [FAIL] T7: returned %', v_int;
  end if;

  -- T8 (a2 is at coffee_chat after T3)
  v_tests := v_tests + 1;
  perform ats_test._test_as('service_role');
  v_int := public.batch_advance_candidates_for_actor(array[v_a2], 'coffee_chat', v_admin, 'application');
  perform ats_test._test_reset();
  if v_int = 0
     and (select stage::text || '/' || status::text from applications where id = v_a2) = 'coffee_chat/in_progress'
     and not exists (select 1 from application_events where application_id = v_a2 and from_stage = 'coffee_chat'
                       and note = 'Deliberation RPC: batch advanced to coffee_chat') then
    v_passed := v_passed + 1; raise notice '  [PASS] T8: an advance from a round they have left changes nothing';
  else
    raise exception '  [FAIL] T8: returned %', v_int;
  end if;

  -- T9
  v_tests := v_tests + 1;
  update applications set stage = 'application', status = 'in_progress' where id = v_a1;
  perform ats_test._test_as('service_role');
  v_int := public.batch_advance_candidates_for_actor(array[v_a1, v_a2], 'group_showcase', v_admin, 'coffee_chat');
  perform ats_test._test_reset();
  v_bool := v_int = 1
     and (select stage from applications where id = v_a1) = 'application'
     and (select stage from applications where id = v_a2) = 'group_showcase';
  perform ats_test._test_as('service_role');
  v_int := public.batch_advance_candidates_for_actor(array[v_a2], 'decision', v_admin, 'final_round');
  perform ats_test._test_reset();
  if v_bool and v_int = 1 and (select stage from applications where id = v_a2) = 'decision' then
    v_passed := v_passed + 1; raise notice '  [PASS] T9: a batch moves only those still in the round';
  else
    raise exception '  [FAIL] T9: returned %', v_int;
  end if;

  -- T10
  v_tests := v_tests + 1;
  update applications set status = 'withdrawn' where id = v_a1;
  perform ats_test._test_as('service_role');
  v_int := public.batch_advance_candidates_for_actor(array[v_a1], 'coffee_chat', v_admin, 'application')
         + public.batch_advance_candidates_for_actor(array[v_a1], 'coffee_chat', v_admin)
         + public.batch_set_candidate_status_for_actor(array[v_a1], 'accepted', null, v_admin)
         + public.batch_set_candidate_status_for_actor(array[v_a1], 'rejected', null, v_admin);
  perform ats_test._test_reset();
  if v_int = 0
     and (select stage::text || '/' || status::text from applications where id = v_a1) = 'application/withdrawn' then
    v_passed := v_passed + 1; raise notice '  [PASS] T10: a withdrawn candidate cannot be advanced, accepted or rejected';
  else
    raise exception '  [FAIL] T10: returned %', v_int;
  end if;

  -- T11
  v_tests := v_tests + 1; v_state := null;
  perform ats_test._test_as('service_role');
  begin
    perform public.reset_candidate_stage_status_for_actor(v_a1, 'application', v_admin);
  exception when others then v_state := sqlstate;
  end;
  perform ats_test._test_reset();
  v_bool := v_state = 'PT409' and (select status from applications where id = v_a1) = 'withdrawn';
  perform ats_test._test_as('service_role');
  v_bool := v_bool and public.reset_candidate_stage_status_for_actor(v_a1, 'application', v_admin, true);
  perform ats_test._test_reset();
  if v_bool
     and (select status from applications where id = v_a1) = 'in_progress'
     and exists (select 1 from application_events
                  where application_id = v_a1 and from_status = 'withdrawn' and to_status = 'in_progress') then
    v_passed := v_passed + 1; raise notice '  [PASS] T11: a reset restores a withdrawn candidate only when confirmed';
  else
    raise exception '  [FAIL] T11: sqlstate=%', v_state;
  end if;

  -- T12: another admin advanced a1 after this page loaded it as undecided.
  v_tests := v_tests + 1;
  update applications set stage = 'group_showcase', status = 'in_progress' where id = v_a1;
  perform ats_test._test_as('service_role');
  v_int := public.batch_set_candidate_status_for_actor(array[v_a1], 'rejected', null, v_admin,
             jsonb_build_object(v_a1, 'coffee_chat/in_progress'), 'coffee_chat');
  v_bool := not public.reset_candidate_stage_status_for_actor(v_a1, 'coffee_chat', v_admin, false,
             jsonb_build_object(v_a1, 'coffee_chat/in_progress'));
  perform ats_test._test_reset();
  if v_int = 0 and v_bool
     and (select stage::text || '/' || status::text from applications where id = v_a1) = 'group_showcase/in_progress' then
    v_passed := v_passed + 1; raise notice '  [PASS] T12: a decision from an out-of-date page changes nothing';
  else
    raise exception '  [FAIL] T12: returned %, %', v_int, v_bool;
  end if;

  -- T13: the same admin sees the advance and rejects them after all. And someone
  -- rejected since the page loaded can't be advanced from it.
  v_tests := v_tests + 1;
  perform ats_test._test_as('service_role');
  v_int := public.batch_set_candidate_status_for_actor(array[v_a1], 'rejected', null, v_admin,
             jsonb_build_object(v_a1, 'group_showcase/in_progress'), 'coffee_chat')
         + public.batch_advance_candidates_for_actor(array[v_a1], 'group_showcase', v_admin, 'coffee_chat',
             jsonb_build_object(v_a1, 'coffee_chat/in_progress'));
  perform ats_test._test_reset();
  if v_int = 1
     and (select stage::text || '/' || status::text from applications where id = v_a1) = 'coffee_chat/rejected' then
    v_passed := v_passed + 1; raise notice '  [PASS] T13: rejecting someone advanced cuts them in the round being decided';
  else
    raise exception '  [FAIL] T13: returned %', v_int;
  end if;

  -- T14: the showcase still moves people on to Decision, and back again.
  v_tests := v_tests + 1;
  update applications set stage = 'group_showcase', status = 'in_progress' where id = v_a1;
  perform ats_test._test_as('service_role');
  v_int := public.batch_set_candidate_status_for_actor(array[v_a1], 'accepted', null, v_admin,
             jsonb_build_object(v_a1, 'group_showcase/in_progress'), 'final_round')
         + public.batch_set_candidate_status_for_actor(array[v_a1], 'rejected', null, v_admin,
             jsonb_build_object(v_a1, 'decision/accepted'), 'group_showcase');
  perform ats_test._test_reset();
  if v_int = 2
     and (select stage::text || '/' || status::text from applications where id = v_a1) = 'decision/rejected' then
    v_passed := v_passed + 1; raise notice '  [PASS] T14: a showcase decision moves them to Decision and can be changed';
  else
    raise exception '  [FAIL] T14: returned %', v_int;
  end if;

  raise notice '=======================================================';
  raise notice 'Candidate transitions suite complete: % / % tests PASSED', v_passed, v_tests;
  raise notice '=======================================================';
  if v_passed <> v_tests then
    raise exception 'Candidate transitions suite failed: % tests failed', v_tests - v_passed;
  end if;
end;
$$;

rollback;
