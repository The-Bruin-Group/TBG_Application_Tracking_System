-- ===========================================================================
-- The Bruin Group ATS — cohort and pool derivation
-- File: db/tests/test_cohort_derivation.sql
--
-- An application's cohort decides its pairwise pool, and since #171 whether it
-- is auto-rejected at intake (junior and senior cohorts). Postgres is the only
-- place the rule lives: derive_grade_cohort / derive_applicant_pool, applied by
-- the sync_application_cohort_pool trigger against the cycle's year.
--   C1. derive_grade_cohort, standing x grad_year against a reference year.
--       A freshman graduating within two years is a junior transfer.
--   C2. derive_applicant_pool: only the freshman cohort is the freshman pool.
--   C3. The trigger stamps cohort and pool on insert, ignoring what the
--       writer sent, and uses the cycle's year as the reference.
--   C4. Changing standing on update re-derives cohort and pool.
-- ===========================================================================

begin;

insert into cycles (id, name, season, year, current_stage, current_phase,
                    applications_open_at, applications_close_at)
values ('c8000000-0000-4000-8000-0000000000c1', 'Cohort Cycle', 'fall', 2036, 'application', 'grading',
        now() - interval '9 days', now() + interval '2 days');

do $$
declare
  v_passed int := 0;
  v_tests  int := 4;
  v_bad    text;
  r        record;
begin
  -- C1 ----------------------------------------------------------------------
  select string_agg(format('%s/%s -> %s (want %s)', standing, grad_year, got, want), '; ')
    into v_bad
  from (
    select c.standing, c.grad_year, c.want,
           derive_grade_cohort(c.standing::standing, c.grad_year::smallint, 2036::smallint)::text as got
    from (values
      ('freshman',  2040, 'freshman'),        -- the usual first-year
      ('freshman',  2039, 'freshman'),        -- ref + 3: still a freshman
      ('freshman',  2038, 'junior_transfer'), -- ref + 2: the boundary
      ('freshman',  2037, 'junior_transfer'),
      ('sophomore', 2039, 'sophomore'),
      ('sophomore', 2037, 'sophomore'),       -- grad year only matters for freshmen
      ('junior',    2038, 'junior'),
      ('senior',    2037, 'senior')
    ) as c(standing, grad_year, want)
  ) t
  where got is distinct from want;
  if v_bad is null then
    v_passed := v_passed + 1; raise notice '  [PASS] C1: derive_grade_cohort over standing x grad_year';
  else
    raise exception '  [FAIL] C1: %', v_bad;
  end if;

  -- C2 ----------------------------------------------------------------------
  select string_agg(format('%s -> %s', c, derive_applicant_pool(c)), '; ')
    into v_bad
  from unnest(enum_range(null::grade_cohort)) as c
  where derive_applicant_pool(c)::text
        is distinct from case when c = 'freshman' then 'freshman' else 'sophomore_plus' end;
  if v_bad is null then
    v_passed := v_passed + 1; raise notice '  [PASS] C2: only the freshman cohort is the freshman pool';
  else
    raise exception '  [FAIL] C2: %', v_bad;
  end if;

  -- C3 ----------------------------------------------------------------------
  -- The writer claims freshman/freshman for all three; the trigger must not
  -- take its word for it.
  insert into applications (id, cycle_id, first_name, last_name, email, grad_year, standing,
                            cohort, pool, majors, gpa, gpa_type)
  values
    ('c8000000-0000-4000-8000-0000000000a1', 'c8000000-0000-4000-8000-0000000000c1', 'Fay', 'Fresh',
     'fay@cohort.test', 2040, 'freshman', 'freshman', 'freshman', 'Econ', 3.7, 'high_school'),
    ('c8000000-0000-4000-8000-0000000000a2', 'c8000000-0000-4000-8000-0000000000c1', 'Tad', 'Transfer',
     'tad@cohort.test', 2038, 'freshman', 'freshman', 'freshman', 'Econ', 3.7, 'high_school'),
    ('c8000000-0000-4000-8000-0000000000a3', 'c8000000-0000-4000-8000-0000000000c1', 'Sid', 'Senior',
     'sid@cohort.test', 2037, 'senior', 'freshman', 'freshman', 'Econ', 3.7, 'college');

  select string_agg(format('%s: %s/%s', first_name, cohort, pool), '; ' order by first_name)
    into v_bad
  from applications
  where cycle_id = 'c8000000-0000-4000-8000-0000000000c1';
  if v_bad = 'Fay: freshman/freshman; Sid: senior/sophomore_plus; Tad: junior_transfer/sophomore_plus' then
    v_passed := v_passed + 1; raise notice '  [PASS] C3: the trigger derives cohort and pool on insert from the cycle year';
  else
    raise exception '  [FAIL] C3: got %', v_bad;
  end if;

  -- C4 ----------------------------------------------------------------------
  update applications set standing = 'junior'
  where id = 'c8000000-0000-4000-8000-0000000000a1';
  select cohort::text as cohort, pool::text as pool into r
  from applications where id = 'c8000000-0000-4000-8000-0000000000a1';
  if r.cohort = 'junior' and r.pool = 'sophomore_plus' then
    v_passed := v_passed + 1; raise notice '  [PASS] C4: a standing change re-derives cohort and pool';
  else
    raise exception '  [FAIL] C4: got %/%', r.cohort, r.pool;
  end if;

  raise notice '=======================================================';
  raise notice 'Cohort derivation suite complete: % / % tests PASSED', v_passed, v_tests;
  raise notice '=======================================================';
  if v_passed <> v_tests then
    raise exception 'Cohort derivation suite failed: % tests failed', v_tests - v_passed;
  end if;
end;
$$;

rollback;
