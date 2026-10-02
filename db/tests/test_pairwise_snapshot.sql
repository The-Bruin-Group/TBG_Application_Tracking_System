-- ===========================================================================
-- The Bruin Group ATS — pairwise admin snapshot verification
-- File: db/tests/test_pairwise_snapshot.sql
--
-- pairwise_admin_snapshot (migration 20260912120000) returns what the admin
-- pairwise tools plan from, as one JSON value.
--   P1. It holds this cycle's comparisons and applications, and no other
--       cycle's; reviewers are admins and members, never applicants.
--   P2. Rows come ordered by id (plans computed from it are deterministic).
--   P3. An empty cycle gives empty arrays, not nulls.
--   P5. Each table is its column names once plus one array per row, in
--       column order.
--   P4. Anyone but the service role is refused, even an admin.
-- ===========================================================================

begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('c8000000-0000-4000-8000-000000000001', 'ps.admin@bruingroup.org',  '{"first_name":"PS","last_name":"Admin"}'),
  ('c8000000-0000-4000-8000-000000000002', 'ps.member@bruingroup.org', '{"first_name":"PS","last_name":"Member"}'),
  ('c8000000-0000-4000-8000-000000000003', 'ps.applicant@ucla.edu',    '{"first_name":"PS","last_name":"Applicant"}');

-- Staff roles are granted by promotion after signup (no allowlist).
update public.users set role = 'admin' where email = 'ps.admin@bruingroup.org';
update public.users set role = 'member' where email = 'ps.member@bruingroup.org';

insert into cycles (id, name, season, year, current_stage, current_phase,
                    applications_open_at, applications_close_at)
values
  ('c8000000-0000-4000-8000-0000000000c1', 'Snapshot Cycle', 'fall',   2037, 'application', 'grading',
   now() - interval '9 days', now() - interval '2 days'),
  ('c8000000-0000-4000-8000-0000000000c2', 'Other Cycle',    'spring', 2037, 'application', 'grading',
   now() - interval '9 days', now() - interval '2 days'),
  ('c8000000-0000-4000-8000-0000000000c3', 'Empty Cycle',    'winter', 2037, 'application', 'setup',
   now() - interval '9 days', now() - interval '2 days');

insert into applications (id, cycle_id, first_name, last_name, email, grad_year, standing, cohort, pool, majors, gpa, gpa_type)
values
  ('c8000000-0000-4000-8000-0000000000a3', 'c8000000-0000-4000-8000-0000000000c1', 'C', 'Three', 'c@ps.test', 2040, 'freshman', 'freshman', 'freshman', 'Econ', 3.5, 'high_school'),
  ('c8000000-0000-4000-8000-0000000000a1', 'c8000000-0000-4000-8000-0000000000c1', 'A', 'One',   'a@ps.test', 2040, 'freshman', 'freshman', 'freshman', 'Econ', 3.5, 'high_school'),
  ('c8000000-0000-4000-8000-0000000000a2', 'c8000000-0000-4000-8000-0000000000c1', 'B', 'Two',   'b@ps.test', 2040, 'freshman', 'freshman', 'freshman', 'Econ', 3.5, 'high_school'),
  ('c8000000-0000-4000-8000-0000000000b1', 'c8000000-0000-4000-8000-0000000000c2', 'X', 'Other', 'x@ps.test', 2040, 'freshman', 'freshman', 'freshman', 'Econ', 3.5, 'high_school'),
  ('c8000000-0000-4000-8000-0000000000b2', 'c8000000-0000-4000-8000-0000000000c2', 'Y', 'Other', 'y@ps.test', 2040, 'freshman', 'freshman', 'freshman', 'Econ', 3.5, 'high_school');

insert into pairwise_comparisons (id, cycle_id, reviewer_id, pool, application_a_id, application_b_id)
values
  ('c8000000-0000-4000-8000-0000000000f2', 'c8000000-0000-4000-8000-0000000000c1', 'c8000000-0000-4000-8000-000000000002', 'freshman',
   'c8000000-0000-4000-8000-0000000000a1', 'c8000000-0000-4000-8000-0000000000a2'),
  ('c8000000-0000-4000-8000-0000000000f1', 'c8000000-0000-4000-8000-0000000000c1', 'c8000000-0000-4000-8000-000000000001', 'freshman',
   'c8000000-0000-4000-8000-0000000000a2', 'c8000000-0000-4000-8000-0000000000a3'),
  ('c8000000-0000-4000-8000-0000000000f9', 'c8000000-0000-4000-8000-0000000000c2', 'c8000000-0000-4000-8000-000000000002', 'freshman',
   'c8000000-0000-4000-8000-0000000000b1', 'c8000000-0000-4000-8000-0000000000b2');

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
  v_snap   jsonb;
  v_empty  jsonb;
  v_state  text;
  v_ids    text[];
  v_tests  int := 0;
  v_passed int := 0;
begin
  raise notice '=======================================================';
  raise notice 'Pairwise admin snapshot suite';
  raise notice '=======================================================';

  perform ats_test._test_as('service_role');
  v_snap  := public.pairwise_admin_snapshot('c8000000-0000-4000-8000-0000000000c1')::jsonb;
  v_empty := public.pairwise_admin_snapshot('c8000000-0000-4000-8000-0000000000c3')::jsonb;
  perform ats_test._test_reset();

  -- P1
  v_tests := v_tests + 1;
  if jsonb_array_length(v_snap #> '{comparisons,rows}') = 2
     and jsonb_array_length(v_snap #> '{applications,rows}') = 3
     and not exists (select 1 from jsonb_array_elements(v_snap #> '{comparisons,rows}') c where c ->> 0 like '%f9')
     and not exists (select 1 from jsonb_array_elements(v_snap #> '{applications,rows}') a where a ->> 0 like '%b_')
     and exists (select 1 from jsonb_array_elements(v_snap #> '{reviewers,rows}') r where r ->> 0 = 'c8000000-0000-4000-8000-000000000002')
     and not exists (select 1 from jsonb_array_elements(v_snap #> '{reviewers,rows}') r where r ->> 3 = 'applicant') then
    v_passed := v_passed + 1; raise notice '  [PASS] P1: this cycle only; reviewers are staff';
  else
    raise exception '  [FAIL] P1: %', v_snap;
  end if;

  -- P2
  v_tests := v_tests + 1;
  select array_agg(e ->> 0 order by ord) into v_ids
  from jsonb_array_elements(v_snap #> '{applications,rows}') with ordinality as t(e, ord);
  if v_ids = array['c8000000-0000-4000-8000-0000000000a1', 'c8000000-0000-4000-8000-0000000000a2', 'c8000000-0000-4000-8000-0000000000a3']
     and (v_snap #> '{comparisons,rows,0}' ->> 0) like '%f1' then
    v_passed := v_passed + 1; raise notice '  [PASS] P2: rows ordered by id';
  else
    raise exception '  [FAIL] P2: %', v_ids;
  end if;

  -- P3
  v_tests := v_tests + 1;
  if v_empty #> '{comparisons,rows}' = '[]'::jsonb and v_empty #> '{applications,rows}' = '[]'::jsonb then
    v_passed := v_passed + 1; raise notice '  [PASS] P3: an empty cycle gives empty arrays';
  else
    raise exception '  [FAIL] P3: %', v_empty;
  end if;

  -- P5
  v_tests := v_tests + 1;
  if v_snap #> '{comparisons,columns}' = '["id","pool","reviewer_id","application_a_id","application_b_id","submitted_at"]'::jsonb
     and (v_snap #> '{comparisons,rows,0}') = jsonb_build_array(
           'c8000000-0000-4000-8000-0000000000f1', 'freshman', 'c8000000-0000-4000-8000-000000000001',
           'c8000000-0000-4000-8000-0000000000a2', 'c8000000-0000-4000-8000-0000000000a3', null)
     and jsonb_array_length(v_snap #> '{applications,columns}') = jsonb_array_length(v_snap #> '{applications,rows,0}')
     and jsonb_array_length(v_snap #> '{reviewers,columns}') = jsonb_array_length(v_snap #> '{reviewers,rows,0}') then
    v_passed := v_passed + 1; raise notice '  [PASS] P5: columns once, one array per row, in column order';
  else
    raise exception '  [FAIL] P5: %', v_snap -> 'comparisons';
  end if;

  -- P4
  v_tests := v_tests + 1; v_state := null;
  perform ats_test._test_as('authenticated', 'c8000000-0000-4000-8000-000000000001');
  begin
    perform public.pairwise_admin_snapshot('c8000000-0000-4000-8000-0000000000c1');
  exception when others then v_state := sqlstate;
  end;
  perform ats_test._test_reset();
  if v_state = '42501' then
    v_passed := v_passed + 1; raise notice '  [PASS] P4: refused to anyone but the service role, even an admin';
  else
    raise exception '  [FAIL] P4: sqlstate=%', v_state;
  end if;

  raise notice '=======================================================';
  raise notice 'Pairwise admin snapshot suite complete: % / % tests PASSED', v_passed, v_tests;
  raise notice '=======================================================';
  if v_passed <> v_tests then
    raise exception 'Pairwise admin snapshot suite failed: % tests failed', v_tests - v_passed;
  end if;
end;
$$;

rollback;
