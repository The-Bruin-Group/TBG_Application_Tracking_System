-- ===========================================================================
-- The Bruin Group ATS — delete_cycle RPC Verification Suite
-- File: db/tests/test_delete_cycle.sql
--
-- Verifies the delete_cycle(uuid) security-definer RPC (migration 020):
--   - Authorization: only the Worker's service key may call it (stage 3b); a
--     signed-in member or applicant is refused by the grant (42501). The
--     Worker checks the actor is an admin before calling.
--   - Guard: the live (is_active) cycle cannot be deleted, must be closed first
--   - Guard: deleting a non-existent cycle raises "No such cycle."
--   - Happy path: a non-live cycle and its ENTIRE public-schema subtree are
--     destroyed, including the application_responses that would otherwise trip
--     the ON DELETE RESTRICT on questions (proving the applications-first delete
--     ordering works). Per migration 040 the RPC no longer deletes the
--     storage.objects rows itself — Supabase rejects direct DML on the storage
--     tables — so it returns those paths in `storage_paths` for the caller to
--     purge via the Storage API. Test 5 asserts both: no public-schema orphans,
--     and the resume path surfaced in `storage_paths`.
--
-- Style mirrors test_rls_security.sql: one transaction, self-contained fixture
-- built for a disposable Spring 2099 cycle, rolled back at the end. Reuses the
-- same deterministic seed role IDs the RLS suite assumes.
-- ===========================================================================

begin;

-- ---------------------------------------------------------------------------
-- Test Harness Helper Functions (create-or-replace; shared with the RLS suite)
-- ---------------------------------------------------------------------------

-- The suite's helpers live in their own schema: since stage 4a client roles
-- have no USAGE on public, and the suite calls these while acting as one.
create schema ats_test;
grant usage on schema ats_test to anon, authenticated, service_role;

create or replace function ats_test._test_set_auth_context(p_user_id uuid, p_role text default 'authenticated')
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user_id::text, 'role', p_role)::text, true);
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

-- ---------------------------------------------------------------------------
-- Test Fixtures
--
-- Seeds the three accounts this suite impersonates and one live (active) cycle,
-- inside this transaction, so the suite depends on no external seed data and the
-- closing ROLLBACK discards it. The disposable non-live cycle under deletion is
-- built inside the runner below. Roles flow through staff_allowlist +
-- handle_new_user(). The live cycle guarantees Test 4 runs instead of skipping.
-- ---------------------------------------------------------------------------

insert into staff_allowlist (email, role, full_name) values
  ('priya.raman@bruingroup.org', 'admin',  'Priya Raman'),
  ('marcus.webb@bruingroup.org', 'member', 'Marcus Webb')
on conflict (email) do nothing;

insert into auth.users (id, email, raw_user_meta_data) values
  ('0077ee7a-934a-9566-24ff-30e69dad8fbd', 'priya.raman@bruingroup.org',
     '{"first_name":"Priya","last_name":"Raman"}'::jsonb),
  ('92f73694-3e5b-cc8a-2b34-ab3f398adf95', 'marcus.webb@bruingroup.org',
     '{"first_name":"Marcus","last_name":"Webb"}'::jsonb),
  ('553ac317-f9ba-be33-1016-91e2ad3c9423', 'jordan.ellis@uclabruin.test',
     '{"first_name":"Jordan","last_name":"Ellis"}'::jsonb)
on conflict (id) do nothing;

-- A live cycle so the "cannot delete the live cycle" guard is actually exercised.
insert into cycles (
  id, name, season, year, current_stage,
  applications_open_at, applications_close_at, target_class_size, is_active
) values (
  '2e046f99-f56b-fd28-a968-da1be7685957', 'Active Fall 2026 Cycle', 'fall', 2026,
  'application', now() - interval '7 days', now() + interval '7 days', 20, true
) on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Main Test Runner
-- ---------------------------------------------------------------------------

do $$
declare
  -- Deterministic Seed User IDs (same as the RLS suite)
  v_admin_id       uuid := '0077ee7a-934a-9566-24ff-30e69dad8fbd'; -- Priya Raman (admin)
  v_member_id      uuid := '92f73694-3e5b-cc8a-2b34-ab3f398adf95'; -- Marcus Webb (member)
  v_applicant_id   uuid := '553ac317-f9ba-be33-1016-91e2ad3c9423'; -- Jordan Ellis (applicant)

  -- Disposable fixture (Spring 2099 — will never collide with real cycles)
  v_cycle_id       uuid := gen_random_uuid();
  v_question_id    uuid := gen_random_uuid();
  v_app_id         uuid := gen_random_uuid();
  v_storage_path   text;

  v_live_cycle_id  uuid;
  v_test_count     integer := 0;
  v_pass_count     integer := 0;
  v_count          bigint;
  v_err_raised     boolean;
  v_err_msg        text;
  v_json_val       jsonb;
begin
  raise notice '=======================================================';
  raise notice 'Starting delete_cycle RPC Verification Suite...';
  raise notice '=======================================================';

  -- -------------------------------------------------------------------------
  -- Fixture: a disposable NON-LIVE cycle carrying one application with a
  -- response (exercises the RESTRICT ordering), a document row, and a matching
  -- storage.objects entry (exercises the returned storage_paths). Built as postgres so
  -- RLS/protection triggers do not interfere; the whole tx rolls back.
  -- -------------------------------------------------------------------------
  perform ats_test._test_reset_auth_context();

  insert into cycles (
    id, name, season, year, current_stage,
    applications_open_at, applications_close_at, target_class_size, is_active
  ) values (
    v_cycle_id, 'Spring 2099 Recruitment (delete_cycle fixture)', 'spring', 2099, 'application',
    now(), now() + interval '30 days', 10, false
  );

  insert into questions (id, cycle_id, key, position, prompt)
  values (v_question_id, v_cycle_id, 'why_tbg', 0, 'Why TBG?');

  insert into applications (
    id, cycle_id, applicant_id, first_name, last_name, email,
    grad_year, standing, pool, majors, gpa, gpa_type
  ) values (
    v_app_id, v_cycle_id, v_applicant_id, 'Delete', 'Fixture', 'delete.fixture@test.invalid',
    2029, 'sophomore', 'sophomore_plus', 'Economics', 3.75, 'college'
  );

  -- The response is the whole point of the RESTRICT test: it references the
  -- question, which is ON DELETE RESTRICT. delete_cycle must clear it (via the
  -- applications delete) before the cycle cascade reaches the question.
  insert into application_responses (application_id, question_id, answer)
  values (v_app_id, v_question_id, to_jsonb('Because consulting.'::text));

  v_storage_path := v_app_id::text || '/resume.pdf';
  insert into documents (application_id, kind, storage_path, filename, content_type, byte_size)
  values (v_app_id, 'resume', v_storage_path, 'resume.pdf', 'application/pdf', 1024);

  insert into storage.objects (bucket_id, name)
  values ('documents', v_storage_path);

  raise notice '--- Fixture built: Spring 2099 cycle % ---', v_cycle_id;

  -- -------------------------------------------------------------------------
  -- TEST 1: Member cannot delete a cycle (authorization)
  -- -------------------------------------------------------------------------
  v_test_count := v_test_count + 1;
  perform ats_test._test_set_auth_context(v_member_id);
  v_err_raised := false;
  begin
    v_json_val := delete_cycle(v_cycle_id);
  exception when others then
    v_err_raised := true;
  end;
  perform ats_test._test_reset_auth_context();
  if v_err_raised and exists (select 1 from cycles where id = v_cycle_id) then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 1: Member delete_cycle raises 42501 and the cycle survives';
  else
    raise exception '  [FAIL] Test 1: Member was able to delete a cycle!';
  end if;

  -- -------------------------------------------------------------------------
  -- TEST 2: Applicant cannot delete a cycle (authorization)
  -- -------------------------------------------------------------------------
  v_test_count := v_test_count + 1;
  perform ats_test._test_set_auth_context(v_applicant_id);
  v_err_raised := false;
  begin
    v_json_val := delete_cycle(v_cycle_id);
  exception when others then
    v_err_raised := true;
  end;
  perform ats_test._test_reset_auth_context();
  if v_err_raised and exists (select 1 from cycles where id = v_cycle_id) then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 2: Applicant delete_cycle raises 42501 and the cycle survives';
  else
    raise exception '  [FAIL] Test 2: Applicant was able to delete a cycle!';
  end if;

  -- -------------------------------------------------------------------------
  -- TEST 3: Deleting a non-existent cycle raises "No such cycle." (as the
  -- Worker calls it: the service role, for an admin). The message is checked so
  -- a permission error can't pass for the guard.
  -- -------------------------------------------------------------------------
  v_test_count := v_test_count + 1;
  perform ats_test._test_set_auth_context(v_admin_id, 'service_role');
  v_err_raised := false; v_err_msg := null;
  begin
    v_json_val := delete_cycle(gen_random_uuid());
  exception when others then
    v_err_raised := true; v_err_msg := sqlerrm;
  end;
  perform ats_test._test_reset_auth_context();
  if v_err_raised and v_err_msg = 'No such cycle.' then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 3: Admin delete of a non-existent cycle is rejected';
  else
    raise exception '  [FAIL] Test 3: expected "No such cycle.", got %', coalesce(v_err_msg, 'no error');
  end if;

  -- -------------------------------------------------------------------------
  -- TEST 4: The live cycle cannot be deleted (must be closed first).
  -- The fixtures seed exactly one active cycle for this; its absence is a
  -- fixture failure, not a skip (the single-active unique index still holds).
  -- -------------------------------------------------------------------------
  select id into v_live_cycle_id from cycles where is_active limit 1;
  if v_live_cycle_id is not null then
    v_test_count := v_test_count + 1;
    perform ats_test._test_set_auth_context(v_admin_id, 'service_role');
    v_err_raised := false; v_err_msg := null;
    begin
      v_json_val := delete_cycle(v_live_cycle_id);
    exception when others then
      v_err_raised := true; v_err_msg := sqlerrm;
    end;
    perform ats_test._test_reset_auth_context();
    if v_err_raised and v_err_msg = 'Close the cycle before deleting it.'
       and exists (select 1 from cycles where id = v_live_cycle_id) then
      v_pass_count := v_pass_count + 1;
      raise notice '  [PASS] Test 4: Admin cannot delete the live cycle; it survives';
    else
      raise exception '  [FAIL] Test 4: The live cycle was deleted!';
    end if;
  else
    raise exception '  [FAIL] Test 4: fixtures missing a live cycle to exercise the live-cycle guard';
  end if;

  -- -------------------------------------------------------------------------
  -- TEST 5: Admin hard-deletes the non-live fixture cycle and its whole subtree.
  -- -------------------------------------------------------------------------
  v_test_count := v_test_count + 1;
  perform ats_test._test_set_auth_context(v_admin_id, 'service_role');
  v_json_val := delete_cycle(v_cycle_id);
  perform ats_test._test_reset_auth_context();

  -- Public-schema subtree must be fully gone. storage.objects is intentionally
  -- NOT included: per migration 040 the RPC leaves the blob for the client to
  -- remove via the Storage API and returns its path in storage_paths instead.
  select count(*) into v_count from (
    select 1 from cycles              where id = v_cycle_id
    union all
    select 1 from applications        where cycle_id = v_cycle_id
    union all
    select 1 from questions           where cycle_id = v_cycle_id
    union all
    select 1 from application_responses where application_id = v_app_id
    union all
    select 1 from documents           where application_id = v_app_id
  ) survivors;

  if (v_json_val ->> 'deleted')::boolean = true
     and v_count = 0
     and ((v_json_val -> 'storage_paths') ? v_storage_path) then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 5: public-schema subtree destroyed and resume path returned in storage_paths for client purge';
  else
    raise exception '  [FAIL] Test 5: delete_cycle left % public-schema orphan(s), or storage_paths missing % (json=%)',
      v_count, v_storage_path, v_json_val;
  end if;

  -- -------------------------------------------------------------------------
  -- Summary Results
  -- -------------------------------------------------------------------------
  raise notice '=======================================================';
  raise notice 'delete_cycle Verification Suite Complete: % / % tests PASSED', v_pass_count, v_test_count;
  raise notice '=======================================================';

  if v_pass_count <> v_test_count then
    raise exception 'delete_cycle Suite failed: % tests failed!', (v_test_count - v_pass_count);
  end if;
end;
$$;

rollback; -- Ensure testing changes are rolled back cleanly
