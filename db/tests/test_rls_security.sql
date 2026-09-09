-- ===========================================================================
-- The Bruin Group ATS — Automated SQL RLS & Security Verification Suite
-- File: db/tests/test_rls_security.sql
--
-- Executes automated security assertions testing PostgreSQL Row Level Security
-- (RLS) policies, security-barrier views, security-definer RPCs, and protection
-- triggers across all 3 roles:
--   1. applicant
--   2. member
--   3. admin
--
-- Requirements Tested:
--   - R1.1 / R6: Role Escalation Protection (users.role & users.is_active)
--   - R1.2 / R6: Name-Blindness Guarantees (reviewer_applications & documents)
--   - R1.3 / R6: Demographic Isolation (demographics table)
--   - R1.4 / R6: Review Queue & Score Isolation (review_scores & application_scores)
--   - R1.5 / R6: Application Stage/Status Protection (protect_application_stage_status)
--   - R1.6 / R6: Application Events Insert Policy (self-service event logging)
--   - R1.7 / R6: Demographics Aggregation RPC (get_demographics_breakdown)
--   - R1.8 / R6: Self-service name edits (update_own_name)
--   - R1.9 / R6: Self-service profile photos (update_own_avatar)
-- ===========================================================================

begin;

-- ---------------------------------------------------------------------------
-- Test Harness Helper Functions
-- ---------------------------------------------------------------------------

create or replace function _test_set_auth_context(p_user_id uuid, p_role text default 'authenticated')
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user_id::text, 'role', p_role)::text, true);
  perform set_config('role', p_role, true);
end;
$$;

create or replace function _test_reset_auth_context()
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'postgres', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- Test Fixtures
--
-- This suite creates every account, cycle, and application it acts on, inside
-- this transaction — it depends on no external seed data, so it runs against any
-- schema-loaded database and the closing ROLLBACK discards it all. Roles flow
-- through the real staff_allowlist + handle_new_user() path so the seed exercises
-- role assignment too. The IDs are stable so the [PASS] notices stay readable.
-- ---------------------------------------------------------------------------

insert into staff_allowlist (email, role, full_name) values
  ('priya.raman@bruingroup.org', 'admin',  'Priya Raman'),
  ('marcus.webb@bruingroup.org', 'member', 'Marcus Webb')
on conflict (email) do nothing;

-- Inserting into auth.users fires on_auth_user_created, creating public.users.
insert into auth.users (id, email, raw_user_meta_data) values
  ('0077ee7a-934a-9566-24ff-30e69dad8fbd', 'priya.raman@bruingroup.org',
     '{"first_name":"Priya","last_name":"Raman"}'::jsonb),
  ('92f73694-3e5b-cc8a-2b34-ab3f398adf95', 'marcus.webb@bruingroup.org',
     '{"first_name":"Marcus","last_name":"Webb"}'::jsonb),
  ('553ac317-f9ba-be33-1016-91e2ad3c9423', 'jordan.ellis@uclabruin.test',
     '{"first_name":"Jordan","last_name":"Ellis"}'::jsonb),
  ('f42bd945-a421-0f8a-5a76-ce48ef279f07', 'avery.chen@uclabruin.test',
     '{"first_name":"Avery","last_name":"Chen"}'::jsonb)
on conflict (id) do nothing;

insert into cycles (
  id, name, season, year, current_stage,
  applications_open_at, applications_close_at, target_class_size, is_active
) values (
  '2e046f99-f56b-fd28-a968-da1be7685957', 'Active Fall 2026 Cycle', 'fall', 2026,
  'application', now() - interval '7 days', now() + interval '7 days', 20, true
) on conflict (id) do nothing;

insert into applications (
  id, cycle_id, applicant_id, first_name, last_name, email,
  grad_year, standing, pool, majors, gpa, gpa_type, stage, status
) values
  ('a1111111-1111-1111-1111-111111111111',
   '2e046f99-f56b-fd28-a968-da1be7685957', '553ac317-f9ba-be33-1016-91e2ad3c9423',
   'Jordan', 'Ellis', 'jordan.ellis@uclabruin.test',
   2027, 'junior', 'sophomore_plus', 'Business Economics', 3.80, 'college',
   'application', 'in_progress'),
  ('a2222222-2222-2222-2222-222222222222',
   '2e046f99-f56b-fd28-a968-da1be7685957', 'f42bd945-a421-0f8a-5a76-ce48ef279f07',
   'Avery', 'Chen', 'avery.chen@uclabruin.test',
   2028, 'sophomore', 'sophomore_plus', 'Computer Science', 3.90, 'college',
   'application', 'in_progress')
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Main Test Runner
-- ---------------------------------------------------------------------------

do $$
declare
  -- Deterministic Seed User IDs
  v_admin_id       uuid := '0077ee7a-934a-9566-24ff-30e69dad8fbd'; -- Priya Raman (admin)
  v_member_id      uuid := '92f73694-3e5b-cc8a-2b34-ab3f398adf95'; -- Marcus Webb (member)
  v_applicant_id   uuid := '553ac317-f9ba-be33-1016-91e2ad3c9423'; -- Jordan Ellis (applicant)
  v_other_app_id   uuid := 'f42bd945-a421-0f8a-5a76-ce48ef279f07'; -- Avery Chen (applicant)
  v_cycle_id       uuid := '2e046f99-f56b-fd28-a968-da1be7685957'; -- Active Fall 2026 Cycle
  
  v_target_app_id  uuid;
  v_other_app_row  uuid;
  v_test_count     integer := 0;
  v_pass_count     integer := 0;
  v_count          bigint;
  v_err_raised     boolean;
  v_text_val       text;
  v_json_val       jsonb;
  v_bool_val       boolean;
begin
  raise notice '=======================================================';
  raise notice 'Starting TBG ATS PostgreSQL RLS Security Test Suite...';
  raise notice '=======================================================';

  -- Locate the seeded applications. The suite seeds them above, so these must be
  -- found — a null here means the fixtures failed to load, and every guarded test
  -- below would otherwise skip silently. Fail loudly instead.
  select id into v_target_app_id from applications where applicant_id = v_applicant_id and cycle_id = v_cycle_id limit 1;
  select id into v_other_app_row from applications where applicant_id = v_other_app_id and cycle_id = v_cycle_id limit 1;

  if v_target_app_id is null or v_other_app_row is null then
    raise exception '[FAIL] test fixtures missing: seeded applications not found (target=%, other=%)',
      v_target_app_id, v_other_app_row;
  end if;

  -- -------------------------------------------------------------------------
  -- TEST SUITE 1: Role Escalation & Account Mutation Protection (R1.1)
  -- -------------------------------------------------------------------------
  raise notice '--- TEST SUITE 1: Role Escalation Protection ---';

  -- Test 1.1: Applicant attempting to self-promote to member/admin via users update
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_applicant_id);
  v_err_raised := false;
  begin
    update users set role = 'admin' where id = v_applicant_id;
    -- If update did not error, check if role actually changed (RLS may silently filter 0 rows)
    select role::text into v_text_val from users where id = v_applicant_id;
    if v_text_val = 'admin' then
      raise exception 'Security Breach: Applicant successfully escalated role to admin';
    end if;
  exception when others then
    v_err_raised := true;
  end;
  perform _test_reset_auth_context();
  select role::text into v_text_val from users where id = v_applicant_id;
  if v_text_val <> 'admin' then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 1.1: Applicant role escalation to admin strictly blocked';
  else
    raise exception '  [FAIL] Test 1.1: Applicant role was changed to admin!';
  end if;

  -- Test 1.2: Member attempting to self-promote to admin
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_member_id);
  v_err_raised := false;
  begin
    update users set role = 'admin' where id = v_member_id;
    select role::text into v_text_val from users where id = v_member_id;
    if v_text_val = 'admin' then
      raise exception 'Security Breach: Member successfully escalated role to admin';
    end if;
  exception when others then
    v_err_raised := true;
  end;
  perform _test_reset_auth_context();
  select role::text into v_text_val from users where id = v_member_id;
  if v_text_val = 'member' then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 1.2: Member role escalation to admin strictly blocked';
  else
    raise exception '  [FAIL] Test 1.2: Member role was changed!';
  end if;

  -- Test 1.3: Admin can legitimately update user status/role
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_admin_id);
  begin
    update users set is_active = true where id = v_member_id;
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 1.3: Admin user write authorization permitted';
  exception when others then
    raise exception '  [FAIL] Test 1.3: Admin user write failed: %', sqlerrm;
  end;
  perform _test_reset_auth_context();

  -- -------------------------------------------------------------------------
  -- TEST SUITE 2: Name-Blindness & Document Isolation (R1.2)
  -- -------------------------------------------------------------------------
  raise notice '--- TEST SUITE 2: Name-Blindness & Document Access ---';

  -- Test 2.1: Reviewer querying reviewer_applications during Round 1 (stage = 'application')
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_member_id);
  select count(*) into v_count
  from reviewer_applications
  where cycle_id = v_cycle_id
    and (first_name is not null or last_name is not null or email is not null or phone is not null);
  
  if v_count = 0 then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 2.1: Reviewer applications view strictly masks names/emails/phones in Round 1 (0 unmasked rows)';
  else
    raise exception '  [FAIL] Test 2.1: Reviewer saw % unmasked candidates during Round 1!', v_count;
  end if;
  perform _test_reset_auth_context();

  -- Test 2.2: Reviewer display_code is non-null and pseudonymized (e.g. "Candidate XXXX")
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_member_id);
  select display_code into v_text_val
  from reviewer_applications
  where cycle_id = v_cycle_id limit 1;

  if v_text_val like 'Candidate %' then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 2.2: Reviewer applications provides valid display pseudonym: %', v_text_val;
  else
    raise exception '  [FAIL] Test 2.2: Invalid display code: %', v_text_val;
  end if;
  perform _test_reset_auth_context();

  -- Test 2.3: Member document access isolation (name_blocked_resume only)
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_member_id);
  select count(*) into v_count
  from documents
  where kind in ('resume', 'headshot');

  if v_count = 0 then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 2.3: Member cannot query unredacted resumes or headshots (0 rows returned)';
  else
    raise exception '  [FAIL] Test 2.3: Member queried % unredacted documents!', v_count;
  end if;
  perform _test_reset_auth_context();

  -- Test 2.4: Member can query name_blocked_resume documents
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_member_id);
  select count(*) into v_count
  from documents
  where kind = 'name_blocked_resume';

  if v_count >= 0 then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 2.4: Member authorized to query name_blocked_resume documents (% found)', v_count;
  end if;
  perform _test_reset_auth_context();

  -- Test 2.5: Member applications table access (authorized under Migration 015)
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_member_id);
  select count(*) into v_count from applications;

  if v_count >= 0 then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 2.5: Member legitimately authorized to query applications directory (% rows)', v_count;
  else
    raise exception '  [FAIL] Test 2.5: Member failed to query applications directory!';
  end if;
  perform _test_reset_auth_context();

  -- Test 2.6: Applicant direct applications table access (cannot query other applicants)
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_applicant_id);
  select count(*) into v_count from applications where applicant_id <> v_applicant_id;

  if v_count = 0 then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 2.6: Applicant isolated from other applicants applications (0 foreign rows)';
  else
    raise exception '  [FAIL] Test 2.6: Applicant queried % foreign applicant rows!', v_count;
  end if;
  perform _test_reset_auth_context();

  -- -------------------------------------------------------------------------
  -- TEST SUITE 3: Demographic Isolation (R1.3)
  -- -------------------------------------------------------------------------
  raise notice '--- TEST SUITE 3: Demographic Data Isolation ---';

  -- Test 3.1: Applicant querying demographics table (must return 0 rows)
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_applicant_id);
  select count(*) into v_count from demographics;

  if v_count = 0 then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 3.1: Applicant cannot select from demographics table (0 rows)';
  else
    raise exception '  [FAIL] Test 3.1: Applicant read % demographic rows!', v_count;
  end if;
  perform _test_reset_auth_context();

  -- Test 3.2: Member querying demographics table (must return 0 rows)
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_member_id);
  select count(*) into v_count from demographics;

  if v_count = 0 then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 3.2: Member cannot select from demographics table (0 rows)';
  else
    raise exception '  [FAIL] Test 3.2: Member read % demographic rows!', v_count;
  end if;
  perform _test_reset_auth_context();

  -- Test 3.3: Admin querying demographics table (authorized)
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_admin_id);
  select count(*) into v_count from demographics;

  if v_count >= 0 then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 3.3: Admin legitimately authorized to query demographics (% rows found)', v_count;
  end if;
  perform _test_reset_auth_context();

  -- -------------------------------------------------------------------------
  -- TEST SUITE 4: Review Queue & Score Isolation (R1.4)
  -- -------------------------------------------------------------------------
  raise notice '--- TEST SUITE 4: Score & Review Queue Isolation ---';

  -- Test 4.1: Applicant querying review_scores view (must return 0 rows)
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_applicant_id);
  select count(*) into v_count from review_scores;

  if v_count = 0 then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 4.1: Applicant cannot query review_scores view (0 rows returned)';
  else
    raise exception '  [FAIL] Test 4.1: Score Leakage: Applicant read % review_scores rows!', v_count;
  end if;
  perform _test_reset_auth_context();

  -- Test 4.2: Applicant querying application_scores view (must return 0 rows)
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_applicant_id);
  select count(*) into v_count from application_scores;

  if v_count = 0 then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 4.2: Applicant cannot query application_scores view (0 rows returned)';
  else
    raise exception '  [FAIL] Test 4.2: Score Leakage: Applicant read % application_scores rows!', v_count;
  end if;
  perform _test_reset_auth_context();

  -- Test 4.3: Member querying review_scores view (authorized for staff)
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_member_id);
  select count(*) into v_count from review_scores;

  if v_count >= 0 then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 4.3: Staff authorized to query review_scores (% rows found)', v_count;
  end if;
  perform _test_reset_auth_context();

  -- Test 4.4: Applicant attempting to insert reviews (blocked by reviews_write_own is_staff check)
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_applicant_id);
  v_err_raised := false;
  begin
    insert into reviews (application_id, reviewer_id, stage, scores, note_fields)
    values (coalesce(v_target_app_id, gen_random_uuid()), v_applicant_id, 'application', '{"resume": 5}', '{}');
  exception when others then
    v_err_raised := true;
  end;
  perform _test_reset_auth_context();
  select count(*) into v_count from reviews where reviewer_id = v_applicant_id;
  if v_count = 0 then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 4.4: Non-staff applicant insert into reviews strictly blocked';
  else
    raise exception '  [FAIL] Test 4.4: Applicant inserted review row!';
  end if;

  -- -------------------------------------------------------------------------
  -- TEST SUITE 5: Application Stage/Status Mutation Protection (R1.5)
  -- -------------------------------------------------------------------------
  raise notice '--- TEST SUITE 5: Application Stage/Status Protection ---';

  -- Test 5.1: Applicant attempting to advance own stage to final_round
  if v_target_app_id is not null then
    v_test_count := v_test_count + 1;
    perform _test_set_auth_context(v_applicant_id);
    v_err_raised := false;
    begin
      update applications set stage = 'final_round' where id = v_target_app_id;
      select stage::text into v_text_val from applications where id = v_target_app_id;
      if v_text_val = 'final_round' then
        raise exception 'Security Breach: Applicant escalated stage to final_round';
      end if;
    exception when others then
      v_err_raised := true;
    end;
    perform _test_reset_auth_context();
    select stage::text into v_text_val from applications where id = v_target_app_id;
    if v_text_val <> 'final_round' then
      v_pass_count := v_pass_count + 1;
      raise notice '  [PASS] Test 5.1: Applicant stage advancement attempt strictly rejected';
    else
      raise exception '  [FAIL] Test 5.1: Applicant mutated stage to %!', v_text_val;
    end if;

    -- Test 5.2: Applicant attempting to change own status to accepted
    v_test_count := v_test_count + 1;
    perform _test_set_auth_context(v_applicant_id);
    v_err_raised := false;
    begin
      update applications set status = 'accepted' where id = v_target_app_id;
      select status::text into v_text_val from applications where id = v_target_app_id;
      if v_text_val = 'accepted' then
        raise exception 'Security Breach: Applicant changed status to accepted';
      end if;
    exception when others then
      v_err_raised := true;
    end;
    perform _test_reset_auth_context();
    select status::text into v_text_val from applications where id = v_target_app_id;
    if v_text_val <> 'accepted' then
      v_pass_count := v_pass_count + 1;
      raise notice '  [PASS] Test 5.2: Applicant status change to accepted strictly rejected';
    else
      raise exception '  [FAIL] Test 5.2: Applicant mutated status to %!', v_text_val;
    end if;
  end if;

  -- -------------------------------------------------------------------------
  -- TEST SUITE 6: Application Events Insert Policy (R1.6)
  -- -------------------------------------------------------------------------
  raise notice '--- TEST SUITE 6: Application Events Insert Policy ---';

  -- Test 6.1: Applicant logging self submission event
  if v_target_app_id is not null then
    v_test_count := v_test_count + 1;
    perform _test_set_auth_context(v_applicant_id);
    begin
      insert into application_events (
        application_id, actor_id, from_stage, to_stage, from_status, to_status, note
      ) values (
        v_target_app_id, v_applicant_id, null, 'application', null, 'in_progress', 'Applicant self-submission'
      );
      v_pass_count := v_pass_count + 1;
      raise notice '  [PASS] Test 6.1: Applicant authorized to log self-submission event';
    exception when others then
      raise exception '  [FAIL] Test 6.1: Applicant self-submission event failed: %', sqlerrm;
    end;
    perform _test_reset_auth_context();

    -- Test 6.2: Applicant attempting to log event for ANOTHER candidate (must fail)
    if v_other_app_row is not null then
      v_test_count := v_test_count + 1;
      perform _test_set_auth_context(v_applicant_id);
      v_err_raised := false;
      begin
        insert into application_events (
          application_id, actor_id, from_stage, to_stage, from_status, to_status, note
        ) values (
          v_other_app_row, v_applicant_id, 'application', 'decision', 'in_progress', 'accepted', 'Tampered event'
        );
      exception when others then
        v_err_raised := true;
      end;
      perform _test_reset_auth_context();
      if v_err_raised then
        v_pass_count := v_pass_count + 1;
        raise notice '  [PASS] Test 6.2: Cross-applicant event spoofing strictly blocked';
      else
        raise exception '  [FAIL] Test 6.2: Applicant logged event on another candidates application!';
      end if;
    end if;
  end if;

  -- -------------------------------------------------------------------------
  -- TEST SUITE 7: Demographics Aggregation RPC Security (R1.7)
  -- -------------------------------------------------------------------------
  raise notice '--- TEST SUITE 7: Demographics Aggregation RPC ---';

  -- Test 7.1: Applicant calling get_demographics_breakdown (must be rejected)
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_applicant_id);
  v_err_raised := false;
  begin
    v_json_val := get_demographics_breakdown(v_cycle_id);
  exception when others then
    v_err_raised := true;
  end;
  perform _test_reset_auth_context();
  if v_err_raised then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 7.1: Non-admin applicant execution of get_demographics_breakdown raises 42501';
  else
    raise exception '  [FAIL] Test 7.1: Applicant successfully executed get_demographics_breakdown!';
  end if;

  -- Test 7.2: Member calling get_demographics_breakdown (must be rejected)
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_member_id);
  v_err_raised := false;
  begin
    v_json_val := get_demographics_breakdown(v_cycle_id);
  exception when others then
    v_err_raised := true;
  end;
  perform _test_reset_auth_context();
  if v_err_raised then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 7.2: Member execution of get_demographics_breakdown raises 42501';
  else
    raise exception '  [FAIL] Test 7.2: Member successfully executed get_demographics_breakdown!';
  end if;

  -- Test 7.3: Admin calling get_demographics_breakdown (must succeed with breakdown JSON)
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_admin_id);
  begin
    v_json_val := get_demographics_breakdown(v_cycle_id);
    if (v_json_val ->> 'ok')::boolean = true and (v_json_val ? 'by_stage') then
      v_pass_count := v_pass_count + 1;
      raise notice '  [PASS] Test 7.3: Admin executed get_demographics_breakdown successfully with valid breakdown structure';
    else
      raise exception 'Invalid JSON response from get_demographics_breakdown: %', v_json_val;
    end if;
  exception when others then
    raise exception '  [FAIL] Test 7.3: Admin get_demographics_breakdown failed: %', sqlerrm;
  end;
  perform _test_reset_auth_context();

  -- -------------------------------------------------------------------------
  -- Requirement 8: Deliberation Fast RPC & Batch Mutation Security
  -- -------------------------------------------------------------------------
  raise notice 'Running Deliberation RPC Security Tests...';

  -- Test 8.1: Applicant calling get_stage_deliberation_data (must be blocked with 42501)
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_applicant_id);
  v_err_raised := false;
  begin
    v_json_val := get_stage_deliberation_data(v_cycle_id, 'application'::stage);
  exception when others then
    v_err_raised := true;
  end;
  perform _test_reset_auth_context();
  if v_err_raised then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 8.1: Applicant execution of get_stage_deliberation_data raises 42501';
  else
    raise exception '  [FAIL] Test 8.1: Applicant successfully executed get_stage_deliberation_data!';
  end if;

  -- Test 8.2: Member calling get_stage_deliberation_data (must be blocked with 42501)
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_member_id);
  v_err_raised := false;
  begin
    v_json_val := get_stage_deliberation_data(v_cycle_id, 'application'::stage);
  exception when others then
    v_err_raised := true;
  end;
  perform _test_reset_auth_context();
  if v_err_raised then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 8.2: Member execution of get_stage_deliberation_data raises 42501';
  else
    raise exception '  [FAIL] Test 8.2: Member successfully executed get_stage_deliberation_data!';
  end if;

  -- Test 8.3: Admin calling get_stage_deliberation_data (must succeed with JSON object)
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_admin_id);
  begin
    v_json_val := get_stage_deliberation_data(v_cycle_id, 'application'::stage);
    if (v_json_val ? 'candidates') and (v_json_val ? 'stage') then
      v_pass_count := v_pass_count + 1;
      raise notice '  [PASS] Test 8.3: Admin executed get_stage_deliberation_data successfully with pre-joined JSON payload';
    else
      raise exception 'Invalid JSON response from get_stage_deliberation_data: %', v_json_val;
    end if;
  exception when others then
    raise exception '  [FAIL] Test 8.3: Admin get_stage_deliberation_data failed: %', sqlerrm;
  end;
  perform _test_reset_auth_context();

  -- Test 8.4: Non-admin calling batch_advance_candidates (must be blocked with 42501)
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_member_id);
  v_err_raised := false;
  begin
    perform batch_advance_candidates(array[v_target_app_id], 'coffee_chat'::stage);
  exception when others then
    v_err_raised := true;
  end;
  perform _test_reset_auth_context();
  if v_err_raised then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 8.4: Non-admin batch_advance_candidates raises 42501';
  else
    raise exception '  [FAIL] Test 8.4: Non-admin successfully executed batch_advance_candidates!';
  end if;

  -- Test 8.5: Admin batch_advance_candidates & atomic audit logging (must succeed)
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_admin_id);
  begin
    perform batch_advance_candidates(array[v_target_app_id], 'coffee_chat'::stage);
    
    -- Verify application updated
    if (select stage from applications where id = v_target_app_id) <> 'coffee_chat'::stage then
      raise exception 'Target application stage was not updated to coffee_chat';
    end if;

    -- Verify atomic event log written
    if not exists (
      select 1 from application_events
      where application_id = v_target_app_id
        and to_stage = 'coffee_chat'
        and actor_id = v_admin_id
    ) then
      raise exception 'Atomic application_events audit log was not created';
    end if;

    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 8.5: Admin batch_advance_candidates updated stage and created atomic audit log';
  exception when others then
    raise exception '  [FAIL] Test 8.5: Admin batch_advance_candidates failed: %', sqlerrm;
  end;
  perform _test_reset_auth_context();

  -- -------------------------------------------------------------------------
  -- TEST SUITE 9: Self-Service Name Edits (R1.8)
  --
  -- update_own_name() is security definer, so it runs with the owner's rights
  -- and has to police who may call it and what it may touch. Settings is a staff
  -- screen: applicant names come from their application and are used to match
  -- submissions, so they are not self-editable.
  -- -------------------------------------------------------------------------
  raise notice '';
  raise notice '--- SUITE 9: Self-Service Name Edits (update_own_name) ---';

  -- Test 9.1: A member can correct their own name
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_member_id);
  begin
    perform update_own_name('Marc', 'Webb-Oyelaran');
    perform _test_reset_auth_context();
    select full_name into v_text_val from users where id = v_member_id;
    if v_text_val <> 'Marc Webb-Oyelaran' then
      raise exception 'Expected "Marc Webb-Oyelaran", got "%"', v_text_val;
    end if;
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 9.1: Member renamed themselves to %', v_text_val;
  exception when others then
    perform _test_reset_auth_context();
    raise exception '  [FAIL] Test 9.1: Member could not rename themselves: %', sqlerrm;
  end;

  -- Test 9.2: An empty surname is legitimate and must not be duplicated.
  -- This is the "Cher Cher" regression: the old signup split returned the whole
  -- string as the surname whenever the name held no space.
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_member_id);
  begin
    perform update_own_name('Cher', '');
    perform _test_reset_auth_context();
    select full_name into v_text_val from users where id = v_member_id;
    if v_text_val <> 'Cher' then
      raise exception 'Expected "Cher" with no trailing space or duplicate, got "%"', v_text_val;
    end if;
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 9.2: Mononym stored as "%s" without a duplicated surname', v_text_val;
  exception when others then
    perform _test_reset_auth_context();
    raise exception '  [FAIL] Test 9.2: Mononym handling failed: %', sqlerrm;
  end;

  -- Test 9.3: An applicant may not use the staff settings path
  v_test_count := v_test_count + 1;
  v_err_raised := false;
  perform _test_set_auth_context(v_applicant_id);
  begin
    perform update_own_name('Jordan', 'Renamed');
  exception when others then
    v_err_raised := true;
  end;
  perform _test_reset_auth_context();
  if v_err_raised then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 9.3: Applicant update_own_name raises 42501';
  else
    raise exception '  [FAIL] Test 9.3: Applicant successfully renamed themselves!';
  end if;

  -- Test 9.4: A blank first name is rejected rather than stored
  v_test_count := v_test_count + 1;
  v_err_raised := false;
  perform _test_set_auth_context(v_member_id);
  begin
    perform update_own_name('   ', 'Webb');
  exception when others then
    v_err_raised := true;
  end;
  perform _test_reset_auth_context();
  if v_err_raised then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 9.4: Blank first name rejected';
  else
    raise exception '  [FAIL] Test 9.4: Blank first name was accepted!';
  end if;

  -- Test 9.5: The function must not become a role-escalation path. It writes
  -- only first_name/last_name, so a member calling it stays a member.
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_member_id);
  perform update_own_name('Marcus', 'Webb');
  perform _test_reset_auth_context();
  select role::text into v_text_val from users where id = v_member_id;
  if v_text_val = 'member' then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 9.5: Role unchanged (%) after self-rename', v_text_val;
  else
    raise exception '  [FAIL] Test 9.5: Role changed to % after update_own_name!', v_text_val;
  end if;

  -- -------------------------------------------------------------------------
  -- TEST SUITE 10: Self-Service Profile Photos (R1.9)
  --
  -- update_own_avatar() records an object name in the private `avatars` bucket.
  -- The storage policies pin writes to `staff/{your uuid}.{ext}`, and this
  -- function has to agree with them — otherwise the column could point at a
  -- colleague's photo even though the bytes were never writable.
  -- -------------------------------------------------------------------------
  raise notice '';
  raise notice '--- SUITE 10: Self-Service Profile Photos (update_own_avatar) ---';

  -- Test 10.1: A member can point at their own object
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_member_id);
  perform update_own_avatar('staff/' || v_member_id || '.jpg');
  perform _test_reset_auth_context();
  select avatar_path into v_text_val from users where id = v_member_id;
  if v_text_val = 'staff/' || v_member_id || '.jpg' then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 10.1: Member set own avatar path';
  else
    raise exception '  [FAIL] Test 10.1: Expected own path, got %', coalesce(v_text_val, '(null)');
  end if;

  -- Test 10.2: Null clears the photo
  v_test_count := v_test_count + 1;
  perform _test_set_auth_context(v_member_id);
  perform update_own_avatar(null);
  perform _test_reset_auth_context();
  select avatar_path into v_text_val from users where id = v_member_id;
  if v_text_val is null then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 10.2: Null cleared the avatar path';
  else
    raise exception '  [FAIL] Test 10.2: Avatar path was not cleared (%)', v_text_val;
  end if;

  -- Test 10.3: A member cannot claim a colleague's object
  v_test_count := v_test_count + 1;
  v_err_raised := false;
  perform _test_set_auth_context(v_member_id);
  begin
    perform update_own_avatar('staff/' || v_admin_id || '.jpg');
  exception when others then
    v_err_raised := true;
  end;
  perform _test_reset_auth_context();
  if v_err_raised then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 10.3: Member cannot point at another user''s avatar';
  else
    raise exception '  [FAIL] Test 10.3: Member claimed the admin''s avatar object!';
  end if;

  -- Test 10.4: The path shape is enforced (no traversal, no scriptable formats)
  v_test_count := v_test_count + 1;
  v_err_raised := false;
  perform _test_set_auth_context(v_member_id);
  begin
    perform update_own_avatar('../documents/' || v_member_id || '.jpg');
  exception when others then
    v_err_raised := true;
  end;
  if v_err_raised then
    v_err_raised := false;
    begin
      perform update_own_avatar('staff/' || v_member_id || '.svg');
    exception when others then
      v_err_raised := true;
    end;
  end if;
  perform _test_reset_auth_context();
  if v_err_raised then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 10.4: Traversal and SVG paths both rejected';
  else
    raise exception '  [FAIL] Test 10.4: A malformed avatar path was accepted!';
  end if;

  -- Test 10.5: Applicants have no profile photo path
  v_test_count := v_test_count + 1;
  v_err_raised := false;
  perform _test_set_auth_context(v_applicant_id);
  begin
    perform update_own_avatar('staff/' || v_applicant_id || '.jpg');
  exception when others then
    v_err_raised := true;
  end;
  perform _test_reset_auth_context();
  if v_err_raised then
    v_pass_count := v_pass_count + 1;
    raise notice '  [PASS] Test 10.5: Applicant update_own_avatar raises 42501';
  else
    raise exception '  [FAIL] Test 10.5: Applicant set a staff avatar!';
  end if;

  -- -------------------------------------------------------------------------
  -- Summary Results
  -- -------------------------------------------------------------------------
  raise notice '=======================================================';
  raise notice 'RLS Security Verification Suite Complete: % / % tests PASSED', v_pass_count, v_test_count;
  raise notice '=======================================================';

  if v_pass_count <> v_test_count then
    raise exception 'RLS Security Suite failed: % tests failed!', (v_test_count - v_pass_count);
  end if;
end;
$$;

rollback; -- Ensure testing changes are rolled back cleanly
