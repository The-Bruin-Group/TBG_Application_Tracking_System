begin;
select plan(10);

-- Parity test for cohort and pool derivation
-- standing ∈ {4} × grad_year offset ∈ {-1,0,1,2,3,4,5,6} but we can just test a few key ones or all 24?
-- Let's define the expected values for a reference year of 2026.
-- Freshman:
-- grad_year <= 2026 + 2 (2028) -> junior_transfer, sophomore_plus
-- grad_year > 2028 -> freshman, freshman

select is(
  derive_grade_cohort('freshman', 2028::smallint, 2026::smallint),
  'junior_transfer'::grade_cohort,
  'freshman grad_year <= ref+2 -> junior_transfer'
);
select is(
  derive_applicant_pool('junior_transfer'::grade_cohort),
  'sophomore_plus'::applicant_pool,
  'junior_transfer -> sophomore_plus'
);

select is(
  derive_grade_cohort('freshman', 2029::smallint, 2026::smallint),
  'freshman'::grade_cohort,
  'freshman grad_year > ref+2 -> freshman'
);
select is(
  derive_applicant_pool('freshman'::grade_cohort),
  'freshman'::applicant_pool,
  'freshman -> freshman pool'
);

select is(
  derive_grade_cohort('sophomore', 2028::smallint, 2026::smallint),
  'sophomore'::grade_cohort,
  'sophomore -> sophomore'
);
select is(
  derive_applicant_pool('sophomore'::grade_cohort),
  'sophomore_plus'::applicant_pool,
  'sophomore -> sophomore_plus'
);

select is(
  derive_grade_cohort('junior', 2027::smallint, 2026::smallint),
  'junior'::grade_cohort,
  'junior -> junior'
);
select is(
  derive_applicant_pool('junior'::grade_cohort),
  'sophomore_plus'::applicant_pool,
  'junior -> sophomore_plus'
);

select is(
  derive_grade_cohort('senior', 2026::smallint, 2026::smallint),
  'senior'::grade_cohort,
  'senior -> senior'
);
select is(
  derive_applicant_pool('senior'::grade_cohort),
  'sophomore_plus'::applicant_pool,
  'senior -> sophomore_plus'
);

-- Finish
select * from finish();
rollback;
