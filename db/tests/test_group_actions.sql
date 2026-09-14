-- ===========================================================================
-- The Bruin Group ATS — group claim / move verification
-- File: db/tests/test_group_actions.sql
--
-- Claims and moves take the actor explicitly (migration 20260911160000). The
-- logic lives in *_core functions; *_for_actor are the Worker's service-role
-- entry points. The old auth.uid() wrappers were dropped in stage 3.
--   G1. claim_for_actor makes the actor a host and assigns them the group.
--   G2. The host must be an active staff member.
--   G3. claim_for_actor refuses a non-service caller.
--   G4. A member calling claim_pnm_group_core directly is stopped: no client
--       role has EXECUTE on it, and the core is SECURITY INVOKER besides, so
--       even a mis-grant could not assign hosts.
--   G5. move_for_actor moves the applicant and records the actor.
--   G6. Same as G4 for move_pnm_group_member_core: a member cannot move anyone.
--   G7. The auth.uid() wrappers are gone (stage 3).
--   G8. The phase window still holds.
-- ===========================================================================

begin;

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

insert into staff_allowlist (email, role, full_name) values
  ('grp.admin@bruingroup.org',    'admin',  'Grp Admin'),
  ('grp.member@bruingroup.org',   'member', 'Grp Member'),
  ('grp.member2@bruingroup.org',  'member', 'Grp Member Two'),
  ('grp.inactive@bruingroup.org', 'member', 'Grp Inactive')
on conflict (email) do nothing;

insert into auth.users (id, email, raw_user_meta_data) values
  ('96000000-0000-4000-8000-000000000001', 'grp.admin@bruingroup.org',    '{"first_name":"Grp","last_name":"Admin"}'),
  ('96000000-0000-4000-8000-000000000002', 'grp.member@bruingroup.org',   '{"first_name":"Grp","last_name":"Member"}'),
  ('96000000-0000-4000-8000-000000000003', 'grp.member2@bruingroup.org',  '{"first_name":"Grp","last_name":"Two"}'),
  ('96000000-0000-4000-8000-000000000004', 'grp.inactive@bruingroup.org', '{"first_name":"Grp","last_name":"Inactive"}'),
  ('96000000-0000-4000-8000-000000000005', 'grp.applicant@uclabruin.test','{"first_name":"Grp","last_name":"Applicant"}');

-- Fixture writes that the protection triggers reserve for admins (stage,
-- is_active) go through as the service role, the way the Worker writes them.
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

update users set is_active = false where id = '96000000-0000-4000-8000-000000000004';

insert into cycles (id, name, season, year, current_stage, current_phase,
                    applications_open_at, applications_close_at, target_class_size)
values ('96000000-0000-4000-8000-0000000000c1', 'Group Test Cycle', 'winter', 2034,
        'coffee_chat', 'setup', now() - interval '9 days', now() - interval '2 days', 10);

insert into applications (id, cycle_id, first_name, last_name, email, grad_year, standing,
                          cohort, pool, majors, gpa, gpa_type, stage, status)
values
  ('96000000-0000-4000-8000-0000000000a1', '96000000-0000-4000-8000-0000000000c1', 'Ann', 'One', 'ann@x.test',
   2037, 'freshman', 'freshman', 'freshman', 'Econ', 3.6, 'high_school', 'coffee_chat', 'in_progress'),
  ('96000000-0000-4000-8000-0000000000a2', '96000000-0000-4000-8000-0000000000c1', 'Bo', 'Two', 'bo@x.test',
   2037, 'freshman', 'freshman', 'freshman', 'Econ', 3.6, 'high_school', 'coffee_chat', 'in_progress');

insert into pnm_groups (id, cycle_id, stage, label, pool, capacity) values
  ('96000000-0000-4000-8000-0000000000e1', '96000000-0000-4000-8000-0000000000c1', 'coffee_chat', 'Group 1', 'freshman', 5),
  ('96000000-0000-4000-8000-0000000000e2', '96000000-0000-4000-8000-0000000000c1', 'coffee_chat', 'Group 2', 'freshman', 5);

insert into pnm_group_members (group_id, stage, application_id) values
  ('96000000-0000-4000-8000-0000000000e1', 'coffee_chat', '96000000-0000-4000-8000-0000000000a1'),
  ('96000000-0000-4000-8000-0000000000e1', 'coffee_chat', '96000000-0000-4000-8000-0000000000a2');

select ats_test._test_reset();

do $$
declare
  v_admin    uuid := '96000000-0000-4000-8000-000000000001';
  v_member   uuid := '96000000-0000-4000-8000-000000000002';
  v_member2  uuid := '96000000-0000-4000-8000-000000000003';
  v_inactive uuid := '96000000-0000-4000-8000-000000000004';
  v_applicnt uuid := '96000000-0000-4000-8000-000000000005';
  v_g1       uuid := '96000000-0000-4000-8000-0000000000e1';
  v_g2       uuid := '96000000-0000-4000-8000-0000000000e2';
  v_a1       uuid := '96000000-0000-4000-8000-0000000000a1';
  v_result   jsonb;
  v_state    text;
  v_tests    int := 0;
  v_passed   int := 0;
begin
  raise notice '=======================================================';
  raise notice 'Group actions suite';
  raise notice '=======================================================';

  -- G1
  v_tests := v_tests + 1;
  perform ats_test._test_as('service_role');
  v_result := public.claim_pnm_group_for_actor(v_g1, v_member);
  perform ats_test._test_reset();
  if exists (select 1 from pnm_group_hosts where group_id = v_g1 and member_id = v_member)
     and (select count(*) from review_assignments where reviewer_id = v_member and stage = 'coffee_chat') = 2
     and (v_result ->> 'assignments_created')::int = 2 then
    v_passed := v_passed + 1; raise notice '  [PASS] G1: claim_for_actor hosts the actor and assigns both applicants';
  else
    raise exception '  [FAIL] G1: %', v_result;
  end if;

  -- G2
  v_tests := v_tests + 1; v_state := null;
  perform ats_test._test_as('service_role');
  begin perform public.claim_pnm_group_for_actor(v_g1, v_applicnt); exception when others then v_state := sqlstate; end;
  if v_state = 'P0001' then
    v_state := null;
    begin perform public.claim_pnm_group_for_actor(v_g1, v_inactive); exception when others then v_state := sqlstate; end;
  end if;
  perform ats_test._test_reset();
  if v_state = 'P0001' and not exists (select 1 from pnm_group_hosts where member_id in (v_applicnt, v_inactive)) then
    v_passed := v_passed + 1; raise notice '  [PASS] G2: an applicant or inactive member cannot be made a host';
  else
    raise exception '  [FAIL] G2: sqlstate=%', v_state;
  end if;

  -- G3
  v_tests := v_tests + 1; v_state := null;
  perform ats_test._test_as('authenticated', v_member2);
  begin perform public.claim_pnm_group_for_actor(v_g2, v_member2); exception when others then v_state := sqlstate; end;
  perform ats_test._test_reset();
  if v_state = '42501' then
    v_passed := v_passed + 1; raise notice '  [PASS] G3: claim_for_actor refuses a non-service caller';
  else
    raise exception '  [FAIL] G3: sqlstate=%', v_state;
  end if;

  -- G4
  v_tests := v_tests + 1; v_state := null;
  perform ats_test._test_as('authenticated', v_member2);
  begin perform public.claim_pnm_group_core(v_g2, v_member2); exception when others then v_state := sqlstate; end;
  perform ats_test._test_reset();
  if v_state is not null and not exists (select 1 from pnm_group_hosts where member_id = v_member2) then
    v_passed := v_passed + 1; raise notice '  [PASS] G4: a member calling claim core directly is stopped by their own rights (%)', v_state;
  else
    raise exception '  [FAIL] G4: direct core call succeeded';
  end if;

  -- G5
  v_tests := v_tests + 1;
  perform ats_test._test_as('service_role');
  v_result := public.move_pnm_group_member_for_actor(v_a1, v_g2, v_admin);
  perform ats_test._test_reset();
  if (v_result ->> 'moved')::boolean
     and exists (select 1 from pnm_group_members where application_id = v_a1 and group_id = v_g2)
     and exists (select 1 from application_events where application_id = v_a1 and actor_id = v_admin and note like 'Moved from Group 1 to Group 2%') then
    v_passed := v_passed + 1; raise notice '  [PASS] G5: move_for_actor moves the applicant and records the actor';
  else
    raise exception '  [FAIL] G5: %', v_result;
  end if;

  -- G6
  v_tests := v_tests + 1; v_state := null;
  perform ats_test._test_as('authenticated', v_member);
  begin perform public.move_pnm_group_member_core(v_a1, v_g1, v_member); exception when others then v_state := sqlstate; end;
  perform ats_test._test_reset();
  if v_state is not null and exists (select 1 from pnm_group_members where application_id = v_a1 and group_id = v_g2) then
    v_passed := v_passed + 1; raise notice '  [PASS] G6: a member calling move core directly is stopped by their own rights (%)', v_state;
  else
    raise exception '  [FAIL] G6: direct core call moved the applicant';
  end if;

  -- G7
  v_tests := v_tests + 1;
  if to_regprocedure('claim_pnm_group_reviews(uuid)') is null
     and to_regprocedure('move_pnm_group_member(uuid, uuid)') is null then
    v_passed := v_passed + 1; raise notice '  [PASS] G7: the auth.uid() wrappers are gone';
  else
    raise exception '  [FAIL] G7: an auth.uid() group wrapper still exists';
  end if;

  -- G8
  v_tests := v_tests + 1; v_state := null;
  update cycles set current_phase = 'closed' where id = '96000000-0000-4000-8000-0000000000c1';
  perform ats_test._test_as('service_role');
  begin perform public.claim_pnm_group_for_actor(v_g1, v_member2); exception when others then v_state := sqlstate; end;
  perform ats_test._test_reset();
  if v_state = 'P0001' then
    v_passed := v_passed + 1; raise notice '  [PASS] G8: claims outside setup/grading are refused';
  else
    raise exception '  [FAIL] G8: sqlstate=%', v_state;
  end if;

  raise notice '=======================================================';
  raise notice 'Group actions suite complete: % / % tests PASSED', v_passed, v_tests;
  raise notice '=======================================================';
  if v_passed <> v_tests then
    raise exception 'Group actions suite failed: % tests failed', v_tests - v_passed;
  end if;
end;
$$;

rollback;
