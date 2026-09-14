-- ===========================================================================
-- The Bruin Group ATS — service-role shim verification
-- File: db/tests/test_service_role_shim.sql
--
-- Migration 20260911120000 makes a service-role PostgREST request count as an
-- admin inside current_role_is() / is_staff(), so the Worker's service-key calls
-- pass the protection triggers and function guards. This suite pins down the
-- two things that must stay true while that shim exists:
--
--   S1. It widens ONLY the service role. A normal user's token, an anonymous
--       request, and a direct connection (no claims at all) behave exactly as
--       before.
--   S2. The service role really does get through the admin paths the Worker
--       uses: an application stage change and an admin RPC. Since stage 3c-3d
--       neither depends on the shim (the stage trigger is gone, the RPC checks
--       nothing about the caller); what still does is RLS, until stage 4.
-- ===========================================================================

begin;

-- The suite's helpers live in their own schema: since stage 4a client roles
-- have no USAGE on public, and the suite calls these while acting as one.
create schema ats_test;
grant usage on schema ats_test to anon, authenticated, service_role;

create or replace function ats_test._test_set_auth_context(p_user_id uuid, p_role text default 'authenticated')
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user_id::text, ''), true);
  perform set_config('request.jwt.claims',
    jsonb_strip_nulls(jsonb_build_object('sub', p_user_id::text, 'role', p_role))::text, true);
  perform set_config('role', p_role, true);
end;
$$;

create or replace function ats_test._test_reset_auth_context()
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'postgres', true);
end;
$$;

-- New functions aren't executable by client roles (stage 3b's default privileges).
grant execute on function ats_test._test_set_auth_context(uuid, text), ats_test._test_reset_auth_context() to public;

-- is_service_role() is internal since stage 3b: only the definer helpers
-- current_role_is() and is_staff() call it, so no client role may. This suite
-- inspects it directly while acting as those roles, so it re-grants it for the
-- length of its transaction. test_function_grants.sql checks the real grants.
grant execute on function is_service_role() to anon, authenticated;

-- Likewise USAGE on schema public, which stage 4a took from client roles: the
-- helpers this suite inspects live there. Stage 4c drops the helpers, the shim
-- and this suite together; test_table_grants.sql checks the real schema grant.
grant usage on schema public to anon, authenticated;

-- Fixtures: one admin, one member, one applicant with an application.
insert into staff_allowlist (email, role, full_name) values
  ('shim.admin@bruingroup.org',  'admin',  'Shim Admin'),
  ('shim.member@bruingroup.org', 'member', 'Shim Member')
on conflict (email) do nothing;

insert into auth.users (id, email, raw_user_meta_data) values
  ('5a1d0000-0000-4000-8000-000000000001', 'shim.admin@bruingroup.org',
     '{"first_name":"Shim","last_name":"Admin"}'::jsonb),
  ('5a1d0000-0000-4000-8000-000000000002', 'shim.member@bruingroup.org',
     '{"first_name":"Shim","last_name":"Member"}'::jsonb),
  ('5a1d0000-0000-4000-8000-000000000003', 'shim.applicant@uclabruin.test',
     '{"first_name":"Shim","last_name":"Applicant"}'::jsonb)
on conflict (id) do nothing;

insert into cycles (
  id, name, season, year, current_stage,
  applications_open_at, applications_close_at, target_class_size, is_active
) values (
  '5a1d0000-0000-4000-8000-0000000000c1', 'Shim Test Cycle', 'winter', 2031,
  'application', now() - interval '7 days', now() + interval '7 days', 20, false
);

insert into applications (
  id, cycle_id, applicant_id, first_name, last_name, email,
  grad_year, standing, cohort, pool, majors, gpa, gpa_type
) values (
  '5a1d0000-0000-4000-8000-0000000000a1', '5a1d0000-0000-4000-8000-0000000000c1',
  '5a1d0000-0000-4000-8000-000000000003', 'Shim', 'Applicant', 'shim.applicant@uclabruin.test',
  2034, 'freshman', 'freshman', 'freshman', 'Economics', 3.90, 'high_school'
);

do $$
declare
  v_admin     uuid := '5a1d0000-0000-4000-8000-000000000001';
  v_member    uuid := '5a1d0000-0000-4000-8000-000000000002';
  v_applicant uuid := '5a1d0000-0000-4000-8000-000000000003';
  v_app       uuid := '5a1d0000-0000-4000-8000-0000000000a1';
  v_bool      boolean;
  v_stage     stage;
  v_raised    boolean;
  v_tests     int := 0;
  v_passed    int := 0;
begin
  raise notice '=======================================================';
  raise notice 'Service-role shim suite';
  raise notice '=======================================================';

  -- -------------------------------------------------------------------------
  -- S1. Nobody but the service role is widened
  -- -------------------------------------------------------------------------

  -- S1.1 direct connection: no claims at all
  v_tests := v_tests + 1;
  perform ats_test._test_reset_auth_context();
  if not is_service_role() and not current_role_is('admin') and not is_staff() then
    v_passed := v_passed + 1;
    raise notice '  [PASS] S1.1: a direct connection (no claims) is not the service role';
  else
    raise exception '  [FAIL] S1.1: a claimless connection was treated as service/admin/staff';
  end if;

  -- S1.2 applicant token
  v_tests := v_tests + 1;
  perform ats_test._test_set_auth_context(v_applicant);
  select is_service_role() or current_role_is('admin') or is_staff() into v_bool;
  perform ats_test._test_reset_auth_context();
  if not v_bool then
    v_passed := v_passed + 1;
    raise notice '  [PASS] S1.2: an applicant token is neither service, admin, nor staff';
  else
    raise exception '  [FAIL] S1.2: an applicant token was widened';
  end if;

  -- S1.3 member token: staff, but not admin, not service
  v_tests := v_tests + 1;
  perform ats_test._test_set_auth_context(v_member);
  select (not is_service_role()) and (not current_role_is('admin')) and is_staff() into v_bool;
  perform ats_test._test_reset_auth_context();
  if v_bool then
    v_passed := v_passed + 1;
    raise notice '  [PASS] S1.3: a member token is staff only';
  else
    raise exception '  [FAIL] S1.3: a member token resolved wrongly';
  end if;

  -- S1.4 admin token still works the normal way (auth.uid() -> admin row)
  v_tests := v_tests + 1;
  perform ats_test._test_set_auth_context(v_admin);
  select (not is_service_role()) and current_role_is('admin') and is_staff() into v_bool;
  perform ats_test._test_reset_auth_context();
  if v_bool then
    v_passed := v_passed + 1;
    raise notice '  [PASS] S1.4: an admin token is admin via its users row, not via the shim';
  else
    raise exception '  [FAIL] S1.4: an admin token resolved wrongly';
  end if;

  -- S1.5 anon request
  v_tests := v_tests + 1;
  perform ats_test._test_set_auth_context(null, 'anon');
  select is_service_role() or current_role_is('admin') or is_staff() into v_bool;
  perform ats_test._test_reset_auth_context();
  if not v_bool then
    v_passed := v_passed + 1;
    raise notice '  [PASS] S1.5: an anon request is not widened';
  else
    raise exception '  [FAIL] S1.5: an anon request was widened';
  end if;

  -- S1.6 the shim widens 'admin' only, never 'member'
  v_tests := v_tests + 1;
  perform ats_test._test_set_auth_context(null, 'service_role');
  select current_role_is('member') into v_bool;
  perform ats_test._test_reset_auth_context();
  if not v_bool then
    v_passed := v_passed + 1;
    raise notice '  [PASS] S1.6: the service role is not reported as a member';
  else
    raise exception '  [FAIL] S1.6: current_role_is(''member'') was true for the service role';
  end if;

  -- S1.7 the applicant still cannot change their own application's stage. RLS
  -- would let them update the row before the deadline; since stage 3d the grant
  -- refuses any client write first (the protect trigger that used to is gone).
  v_tests := v_tests + 1;
  v_raised := false;
  perform ats_test._test_set_auth_context(v_applicant);
  begin
    update applications set stage = 'coffee_chat' where id = v_app;
  exception when others then
    v_raised := true;
  end;
  perform ats_test._test_reset_auth_context();
  if v_raised then
    v_passed := v_passed + 1;
    raise notice '  [PASS] S1.7: an applicant still cannot change their application stage';
  else
    raise exception '  [FAIL] S1.7: an applicant changed their application stage';
  end if;

  -- -------------------------------------------------------------------------
  -- S2. The service role gets through the admin-only paths
  -- -------------------------------------------------------------------------

  -- S2.1 helpers
  v_tests := v_tests + 1;
  perform ats_test._test_set_auth_context(null, 'service_role');
  select is_service_role() and current_role_is('admin') and is_staff() into v_bool;
  perform ats_test._test_reset_auth_context();
  if v_bool then
    v_passed := v_passed + 1;
    raise notice '  [PASS] S2.1: the service role counts as admin and staff';
  else
    raise exception '  [FAIL] S2.1: the service role was not widened';
  end if;

  -- S2.2 the service role can advance an application's stage (no trigger is in
  -- the way since stage 3d; the Worker decides who may)
  v_tests := v_tests + 1;
  v_raised := false;
  perform ats_test._test_set_auth_context(null, 'service_role');
  begin
    update applications set stage = 'coffee_chat' where id = v_app;
  exception when others then
    v_raised := true;
  end;
  perform ats_test._test_reset_auth_context();
  select stage into v_stage from applications where id = v_app;
  if not v_raised and v_stage = 'coffee_chat' then
    v_passed := v_passed + 1;
    raise notice '  [PASS] S2.2: the service role can change an application stage';
  else
    raise exception '  [FAIL] S2.2: the service role could not change the stage (raised=%, stage=%)', v_raised, v_stage;
  end if;

  -- S2.3 an admin RPC runs for the service role. Since stage 3c it checks nothing
  -- about the caller (only the service role can execute it).
  v_tests := v_tests + 1;
  v_raised := false;
  perform ats_test._test_set_auth_context(null, 'service_role');
  begin
    perform update_cycle_field_config('5a1d0000-0000-4000-8000-0000000000c1', '{"shim": true}'::jsonb);
  exception when others then
    v_raised := true;
  end;
  perform ats_test._test_reset_auth_context();
  if not v_raised and (select field_config ->> 'shim' from cycles
                       where id = '5a1d0000-0000-4000-8000-0000000000c1') = 'true' then
    v_passed := v_passed + 1;
    raise notice '  [PASS] S2.3: an admin RPC runs for the service role';
  else
    raise exception '  [FAIL] S2.3: an admin RPC refused the service role';
  end if;

  raise notice '=======================================================';
  raise notice 'Service-role shim suite complete: % / % tests PASSED', v_passed, v_tests;
  raise notice '=======================================================';

  if v_passed <> v_tests then
    raise exception 'Service-role shim suite failed: % tests failed', v_tests - v_passed;
  end if;
end;
$$;

rollback;
