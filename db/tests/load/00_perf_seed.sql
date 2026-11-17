-- ===========================================================================
-- Scalability load seed.
--
-- Builds a large synthetic recruiting cycle for timing the hot read paths:
-- N applicants, M reviewers, N*k reviews (complete, submitted), and a body of
-- pairwise comparisons. All in one pool (sophomore_plus) so application_rankings
-- has a full dataset to solve over.
--
-- Meant for a throwaway load-test database. Apply after the auth shim + schema +
-- grants. Pass a tier: psql -v tier=small|large|xl -f 00_perf_seed.sql
--   small ~   300 applicants /  25 reviewers /  5 reviews ea /  3k comparisons
--   large ~ 1,000 applicants /  60 reviewers / 12 reviews ea / 15k comparisons
--   xl    ~ 4,000 applicants / 150 reviewers / 15 reviews ea / 60k comparisons
-- ===========================================================================

create or replace function perf_seed(
  p_apps            int,
  p_reviewers       int,
  p_reviews_per_app int,
  p_comparisons     int
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_cycle uuid;
  v_admin uuid := gen_random_uuid();
begin
  if p_reviews_per_app > p_reviewers then
    raise exception 'reviews_per_app (%) cannot exceed reviewers (%)', p_reviews_per_app, p_reviewers;
  end if;

  -- Bypass the per-row auth trigger; we insert public.users directly for speed.
  alter table auth.users disable trigger on_auth_user_created;

  -- Deterministic id maps so applications/reviews/comparisons can reference them.
  create temp table _perf_rev on commit drop as
    select gs as idx, gen_random_uuid() as id from generate_series(1, p_reviewers) gs;
  create temp table _perf_app on commit drop as
    select gs as idx, gen_random_uuid() as user_id, gen_random_uuid() as app_id
    from generate_series(1, p_apps) gs;

  -- auth.users rows (FK target for public.users).
  insert into auth.users (id, email)
    select v_admin, 'admin@perf.test'
    union all select id, 'rev'  || idx || '@perf.test' from _perf_rev
    union all select user_id, 'app' || idx || '@perf.test' from _perf_app;

  -- public.users with explicit roles. (Until stage 3d a protect trigger reset a
  -- direct writer's role to 'applicant', and this set a bypass flag to get past
  -- it; the trigger and the flag are gone.)
  insert into users (id, first_name, last_name, email, role)
    values (v_admin, 'Perf', 'Admin', 'admin@perf.test', 'admin');
  insert into users (id, first_name, last_name, email, role)
    select id, 'Rev', idx::text, 'rev' || idx || '@perf.test', 'member' from _perf_rev;
  insert into users (id, first_name, last_name, email, role)
    select user_id, 'App', idx::text, 'app' || idx || '@perf.test', 'applicant' from _perf_app;

  alter table auth.users enable trigger on_auth_user_created;

  -- Active cycle; the seed trigger populates round_categories for 'application'
  -- (resume/why_tbg/why_consulting), which is what makes a review "complete".
  insert into cycles (
    id, name, season, year, current_stage,
    applications_open_at, applications_close_at, is_active
  ) values (
    gen_random_uuid(), 'Perf Load Cycle', 'fall', 2099, 'application',
    now() - interval '1 day', now() + interval '30 days', true
  ) returning id into v_cycle;

  update cycles set current_phase = 'grading' where id = v_cycle;

  -- GPA spans 3.00-4.00 over 101 distinct values. The modulus is bounded by
  -- applications_gpa_range (gpa >= 0 and gpa <= 4.00) and has to be kept in step
  -- with it: it was 130, sized to the original 4.30 ceiling, and when
  -- 20260927000100_gpa_cap_four.sql tightened that to 4.00 every tier began
  -- failing on applicant 101's 4.01 -- before a single timing ran.
  insert into applications (
    id, cycle_id, applicant_id, first_name, last_name, email,
    grad_year, standing, pool, majors, gpa, gpa_type, stage, status, submitted_at
  )
  select a.app_id, v_cycle, a.user_id, 'App', a.idx::text, 'app' || a.idx || '@perf.test',
         2028, 'sophomore', 'sophomore_plus', 'Economics',
         3.00 + (a.idx % 101) / 100.0, 'college', 'application', 'in_progress', now()
  from _perf_app a;

  -- Each application gets p_reviews_per_app distinct reviewers (round-robin),
  -- with a complete, submitted scorecard.
  insert into review_assignments (application_id, reviewer_id, stage)
  select a.app_id, r.id, 'application'
  from _perf_app a
  cross join generate_series(0, p_reviews_per_app - 1) j
  join _perf_rev r on r.idx = 1 + ((a.idx + j) % p_reviewers);

  insert into reviews (application_id, reviewer_id, stage, scores, submitted_at)
  select a.app_id, r.id, 'application',
         jsonb_build_object(
           'resume',         1 + ((a.idx + j) % 5),
           'why_tbg',        1 + ((a.idx + j + 1) % 5),
           'why_consulting', 1 + ((a.idx + j + 2) % 5)
         ),
         now()
  from _perf_app a
  cross join generate_series(0, p_reviews_per_app - 1) j
  join _perf_rev r on r.idx = 1 + ((a.idx + j) % p_reviewers);

  -- Pairwise comparisons: give each reviewer ~p_comparisons/p_reviewers distinct
  -- pairs. Within a reviewer, a = app[c] varies per c (distinct); b sits a
  -- reviewer-specific, non-zero offset away so a<>b. a<b enforced by ordering.
  insert into pairwise_comparisons (
    cycle_id, reviewer_id, pool,
    application_a_id, application_b_id, winner_application_id, submitted_at
  )
  select v_cycle, r.id, 'sophomore_plus',
         least(aa.app_id, bb.app_id), greatest(aa.app_id, bb.app_id), aa.app_id, now()
  from _perf_rev r
  cross join generate_series(1, greatest(1, p_comparisons / p_reviewers)) c
  join _perf_app aa on aa.idx = 1 + ((c - 1) % p_apps)
  join _perf_app bb on bb.idx = 1 + ((c - 1 + 1 + (r.idx % (p_apps - 1))) % p_apps)
  on conflict (reviewer_id, application_a_id, application_b_id) do nothing;

  raise notice 'perf_seed: % applicants, % reviewers, % reviews, % comparisons seeded into cycle %',
    p_apps, p_reviewers,
    (select count(*) from reviews r join applications a on a.id = r.application_id where a.cycle_id = v_cycle),
    (select count(*) from pairwise_comparisons where cycle_id = v_cycle),
    v_cycle;

  return v_cycle;
end;
$$;

-- Map the tier to counts and seed. Requires -v tier=small|large|xl.
select perf_seed(
  case :'tier' when 'small' then 300  when 'xl' then 4000  else 1000 end,
  case :'tier' when 'small' then 25   when 'xl' then 150   else 60   end,
  case :'tier' when 'small' then 5    when 'xl' then 15    else 12   end,
  case :'tier' when 'small' then 3000 when 'xl' then 60000 else 15000 end
);
