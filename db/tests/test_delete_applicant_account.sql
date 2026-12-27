-- ===========================================================================
-- The Bruin Group ATS — delete_applicant_account verification
-- File: db/tests/test_delete_applicant_account.sql
--
-- public.delete_applicant_account(p_applicant) deletes whatever applicant it is handed,
-- auth.users row included, so the properties that matter are about refusal:
--
--   A1. The service role deletes an applicant: the users and auth.users rows are
--       gone and their document paths come back for the Storage purge.
--   A2. It refuses to delete a staff account, and the account survives.
--   A3. Only the service role can run it. CI's 01_grants.sql grants EXECUTE on
--       every function to `authenticated`, so this checks the in-body refusal —
--       the guard that still holds if a grant is ever wrong.
--   A4. An unknown id raises rather than silently succeeding.
--   A5. History stays append-only: its text can't change, with or without its
--       actor being blanked. (A1's applicant has history of their own, which
--       deleting them blanks.)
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

insert into auth.users (id, email, raw_user_meta_data) values
  ('de100000-0000-4000-8000-000000000001', 'del.applicant@uclabruin.test', '{"first_name":"Del","last_name":"Applicant"}'),
  ('de100000-0000-4000-8000-000000000002', 'del.member@bruingroup.org',    '{"first_name":"Del","last_name":"Member"}'),
  ('de100000-0000-4000-8000-000000000003', 'del.other@uclabruin.test',     '{"first_name":"Del","last_name":"Other"}');

-- Staff roles are granted by promotion after signup (no allowlist).
update public.users set role = 'member' where email = 'del.member@bruingroup.org';

insert into cycles (id, name, season, year, current_stage, applications_open_at, applications_close_at)
values ('de100000-0000-4000-8000-0000000000c1', 'Delete Test Cycle', 'fall', 2033, 'application',
        now() - interval '1 day', now() + interval '1 day');

insert into applications (id, cycle_id, applicant_id, first_name, last_name, email,
                          grad_year, standing, cohort, pool, majors, gpa, gpa_type)
values ('de100000-0000-4000-8000-0000000000a1', 'de100000-0000-4000-8000-0000000000c1',
        'de100000-0000-4000-8000-000000000001', 'Del', 'Applicant', 'del.applicant@uclabruin.test',
        2036, 'freshman', 'freshman', 'freshman', 'Econ', 3.7, 'high_school');

insert into documents (application_id, kind, storage_path, filename, content_type, byte_size)
values ('de100000-0000-4000-8000-0000000000a1', 'resume',
        'de100000-0000-4000-8000-0000000000a1/resume.pdf', 'resume.pdf', 'application/pdf', 1024);

-- What submitting through the form records.
insert into application_events (application_id, actor_id, note)
values ('de100000-0000-4000-8000-0000000000a1', 'de100000-0000-4000-8000-000000000001', 'Application submitted');

do $$
declare
  v_applicant uuid := 'de100000-0000-4000-8000-000000000001';
  v_member    uuid := 'de100000-0000-4000-8000-000000000002';
  v_other     uuid := 'de100000-0000-4000-8000-000000000003';
  v_result    jsonb;
  v_state     text;
  v_tests     int := 0;
  v_passed    int := 0;
begin
  raise notice '=======================================================';
  raise notice 'delete_applicant_account suite';
  raise notice '=======================================================';

  -- A3 first, while every account still exists.
  -- A3.1 an authenticated caller — even the applicant themself — is refused.
  v_tests := v_tests + 1; v_state := null;
  perform ats_test._test_as('authenticated', v_other);
  begin
    perform public.delete_applicant_account(v_applicant);
  exception when others then
    v_state := sqlstate;
  end;
  perform ats_test._test_reset();
  if v_state = '42501' and exists (select 1 from users where id = v_applicant) then
    v_passed := v_passed + 1;
    raise notice '  [PASS] A3.1: an authenticated caller with EXECUTE is refused, nothing deleted';
  else
    raise exception '  [FAIL] A3.1: authenticated caller not refused (sqlstate=%)', v_state;
  end if;

  -- A3.2 anon is refused.
  v_tests := v_tests + 1; v_state := null;
  perform ats_test._test_as('anon');
  begin
    perform public.delete_applicant_account(v_applicant);
  exception when others then
    v_state := sqlstate;
  end;
  perform ats_test._test_reset();
  if v_state = '42501' then
    v_passed := v_passed + 1;
    raise notice '  [PASS] A3.2: anon is refused';
  else
    raise exception '  [FAIL] A3.2: anon not refused (sqlstate=%)', v_state;
  end if;

  -- A3.3 a direct connection carries no claims and is refused too.
  v_tests := v_tests + 1; v_state := null;
  begin
    perform public.delete_applicant_account(v_applicant);
  exception when others then
    v_state := sqlstate;
  end;
  if v_state = '42501' then
    v_passed := v_passed + 1;
    raise notice '  [PASS] A3.3: a claimless connection is refused';
  else
    raise exception '  [FAIL] A3.3: claimless connection not refused (sqlstate=%)', v_state;
  end if;

  -- A2 the service role will not delete a staff account.
  v_tests := v_tests + 1; v_state := null;
  perform ats_test._test_as('service_role');
  begin
    perform public.delete_applicant_account(v_member);
  exception when others then
    v_state := sqlstate;
  end;
  perform ats_test._test_reset();
  if v_state = '42501' and exists (select 1 from users where id = v_member)
     and exists (select 1 from auth.users where id = v_member) then
    v_passed := v_passed + 1;
    raise notice '  [PASS] A2: a staff account is refused and survives';
  else
    raise exception '  [FAIL] A2: staff target not refused (sqlstate=%)', v_state;
  end if;

  -- A4 an unknown id raises.
  v_tests := v_tests + 1; v_state := null;
  perform ats_test._test_as('service_role');
  begin
    perform public.delete_applicant_account('de100000-0000-4000-8000-0000000000ff');
  exception when others then
    v_state := sqlstate;
  end;
  perform ats_test._test_reset();
  if v_state = 'P0002' then
    v_passed := v_passed + 1;
    raise notice '  [PASS] A4: an unknown account raises P0002';
  else
    raise exception '  [FAIL] A4: unknown account did not raise P0002 (sqlstate=%)', v_state;
  end if;

  -- A5 history is still append-only.
  v_tests := v_tests + 1;
  v_state := null;
  begin
    update application_events set note = 'rewritten' where actor_id = v_applicant;
  exception when others then
    v_state := sqlerrm;
  end;
  if v_state is distinct from 'application_events is append-only' then
    raise exception '  [FAIL] A5: a note was rewritten (%)', v_state;
  end if;
  v_state := null;
  begin
    update application_events set note = 'rewritten', actor_id = null where actor_id = v_applicant;
  exception when others then
    v_state := sqlerrm;
  end;
  if v_state is distinct from 'application_events is append-only' then
    raise exception '  [FAIL] A5: a note was rewritten along with its actor (%)', v_state;
  end if;
  v_passed := v_passed + 1;
  raise notice '  [PASS] A5: history text cannot be changed';

  -- A1 the service role deletes the applicant and returns their paths.
  v_tests := v_tests + 1;
  perform ats_test._test_as('service_role');
  v_result := public.delete_applicant_account(v_applicant);
  perform ats_test._test_reset();
  if (v_result ->> 'ok')::boolean
     and v_result -> 'storage_paths' = '["de100000-0000-4000-8000-0000000000a1/resume.pdf"]'::jsonb
     and not exists (select 1 from users where id = v_applicant)
     and not exists (select 1 from auth.users where id = v_applicant)
     and not exists (select 1 from applications where id = 'de100000-0000-4000-8000-0000000000a1')
     and exists (select 1 from users where id = v_other) then
    v_passed := v_passed + 1;
    raise notice '  [PASS] A1: applicant deleted (users, auth.users, cascade) and document path returned';
  else
    raise exception '  [FAIL] A1: unexpected result %', v_result;
  end if;

  raise notice '=======================================================';
  raise notice 'delete_applicant_account suite complete: % / % tests PASSED', v_passed, v_tests;
  raise notice '=======================================================';
  if v_passed <> v_tests then
    raise exception 'delete_applicant_account suite failed: % tests failed', v_tests - v_passed;
  end if;
end;
$$;

rollback;
