-- ===========================================================================
-- The Bruin Group ATS — Final Round sections
-- File: db/tests/test_final_round_sections.sql
--
-- Migration 20260921000300 split Final Round into three 1-5 sections (Walk Me
-- Through Your Resume, Behavioral, Case).
--   S1. A new cycle's Final Round scores the three sections, not "overall".
--   S2. A review scoring all three is complete, and its overall_score is their
--       mean — the 1-5 number deliberation already shows.
--   S3. A review missing a section is not complete.
--   S4. Re-seeding a cycle still on "overall" leaves its Final Round alone
--       rather than adding sections beside it.
-- ===========================================================================

begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('f5000000-0000-4000-8000-000000000001', 'fr.one@bruingroup.org', '{"first_name":"FR","last_name":"One"}'),
  ('f5000000-0000-4000-8000-000000000002', 'fr.two@bruingroup.org', '{"first_name":"FR","last_name":"Two"}');

-- Staff roles are granted by promotion after signup (no allowlist).
update public.users set role = 'member' where email = 'fr.one@bruingroup.org';
update public.users set role = 'member' where email = 'fr.two@bruingroup.org';

-- Fixture writes go through as the service role, the way the Worker makes them.
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

insert into cycles (id, name, season, year, current_stage, current_phase,
                    applications_open_at, applications_close_at)
values ('f5000000-0000-4000-8000-0000000000c1', 'Final Round Cycle', 'spring', 2037, 'group_showcase', 'grading',
        now() - interval '30 days', now() - interval '20 days');

-- S1: the cycle was seeded with the three sections.
do $$
declare keys text[];
begin
  select array_agg(key order by position) into keys
  from round_categories
  where cycle_id = 'f5000000-0000-4000-8000-0000000000c1' and stage = 'final_round';
  if keys is distinct from array['resume_walkthrough', 'behavioral', 'case'] then
    raise exception 'S1: expected Final Round sections [resume_walkthrough, behavioral, case], got %', keys;
  end if;
end;
$$;

insert into applications (id, cycle_id, first_name, last_name, email, grad_year, standing, cohort, pool, majors, gpa, gpa_type, stage)
select id, 'f5000000-0000-4000-8000-0000000000c1', 'Cand', n, lower(n) || '@fr.test', 2039, 'freshman', 'freshman', 'freshman', 'Econ', 3.5, 'high_school', 'group_showcase'
from (values ('f5000000-0000-4000-8000-00000000000a'::uuid, 'A'),
             ('f5000000-0000-4000-8000-00000000000b'::uuid, 'B')) v(id, n);

-- A gets 5/4/3 from Reviewer Two, and a draft missing its Case score from
-- Reviewer One.
insert into reviews (application_id, reviewer_id, stage, scores, submitted_at) values
  ('f5000000-0000-4000-8000-00000000000a', 'f5000000-0000-4000-8000-000000000002', 'final_round',
   '{"resume_walkthrough":5,"behavioral":4,"case":3}', now()),
  ('f5000000-0000-4000-8000-00000000000a', 'f5000000-0000-4000-8000-000000000001', 'final_round',
   '{"resume_walkthrough":5,"behavioral":4,"case":null}', null);

do $$
declare
  v_complete boolean;
  v_overall  numeric;
begin
  -- S2: all three sections scored → complete, averaged onto 1-5.
  select is_complete, overall_score into v_complete, v_overall
  from review_scores
  where application_id = 'f5000000-0000-4000-8000-00000000000a'
    and reviewer_id = 'f5000000-0000-4000-8000-000000000002';
  if not v_complete then
    raise exception 'S2: a review scoring all three sections is not complete';
  end if;
  if v_overall <> 4 then
    raise exception 'S2: expected a 5/4/3 review to average 4, got %', v_overall;
  end if;

  -- S3: a missing section keeps it incomplete.
  select is_complete into v_complete
  from review_scores
  where application_id = 'f5000000-0000-4000-8000-00000000000a'
    and reviewer_id = 'f5000000-0000-4000-8000-000000000001';
  if v_complete then
    raise exception 'S3: a review missing its Case score counted as complete';
  end if;
end;
$$;

-- S4: a cycle still on "overall" keeps it when re-seeded.
insert into cycles (id, name, season, year, current_stage, current_phase,
                    applications_open_at, applications_close_at)
values ('f5000000-0000-4000-8000-0000000000c2', 'Legacy Cycle', 'spring', 2036, 'group_showcase', 'grading',
        now() - interval '400 days', now() - interval '390 days');

delete from round_categories
where cycle_id = 'f5000000-0000-4000-8000-0000000000c2' and stage = 'final_round';
insert into round_categories (cycle_id, stage, key, label, position)
values ('f5000000-0000-4000-8000-0000000000c2', 'final_round', 'overall', 'Overall Rating', 0);

select seed_default_round_config('f5000000-0000-4000-8000-0000000000c2');

do $$
declare keys text[];
begin
  select array_agg(key order by position) into keys
  from round_categories
  where cycle_id = 'f5000000-0000-4000-8000-0000000000c2' and stage = 'final_round';
  if keys is distinct from array['overall'] then
    raise exception 'S4: re-seeding a cycle on "overall" changed its Final Round to %', keys;
  end if;
end;
$$;

rollback;
