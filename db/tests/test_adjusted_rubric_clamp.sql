-- ===========================================================================
-- The Bruin Group ATS — rubric adjusted means stay on the 1-5 scale
-- File: db/tests/test_adjusted_rubric_clamp.sql
--
-- application_scores_adjusted() returned mu + candidate_effect unclamped.
-- Migration 20260921000200 clamps it to [1, 5], as deliberation's already was.
--
-- Reviewer One is harsh: 1s for B and C, and a 5 for A. Reviewer Two gives B
-- and C 5s. The model reads Reviewer One as severe, so A's 5 counts for more
-- than a 5 — unclamped, A comes out near 6.3.
--   C1. Every adjusted mean is within [1, 5].
--   C2. A's is pinned at 5, so the fixture still exercises the clamp.
--   C3. adjustment is taken from the clamped value.
--   C4. The same scores cast as deliberation votes give the same adjusted means
--       (to its two decimals): both read fit_candidate_scores().
-- ===========================================================================

begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('c1a00000-0000-4000-8000-000000000001', 'cl.one@bruingroup.org', '{"first_name":"CL","last_name":"One"}'),
  ('c1a00000-0000-4000-8000-000000000002', 'cl.two@bruingroup.org', '{"first_name":"CL","last_name":"Two"}');

-- Staff roles are granted by promotion after signup (no allowlist).
update public.users set role = 'member' where email = 'cl.one@bruingroup.org';
update public.users set role = 'member' where email = 'cl.two@bruingroup.org';

-- Fixture writes go through as the service role, the way the Worker makes them.
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

insert into cycles (id, name, season, year, current_stage, current_phase,
                    applications_open_at, applications_close_at)
values ('c1a00000-0000-4000-8000-0000000000c1', 'Clamp Cycle', 'spring', 2038, 'coffee_chat', 'grading',
        now() - interval '30 days', now() - interval '20 days');

insert into applications (id, cycle_id, first_name, last_name, email, grad_year, standing, cohort, pool, majors, gpa, gpa_type, stage)
select id, 'c1a00000-0000-4000-8000-0000000000c1', 'Cand', n, lower(n) || '@cl.test', 2039, 'freshman', 'freshman', 'freshman', 'Econ', 3.5, 'high_school', 'coffee_chat'
from (values ('c1a00000-0000-4000-8000-00000000000a'::uuid, 'A'),
             ('c1a00000-0000-4000-8000-00000000000b'::uuid, 'B'),
             ('c1a00000-0000-4000-8000-00000000000c'::uuid, 'C')) v(id, n);

insert into reviews (application_id, reviewer_id, stage, scores, submitted_at) values
  ('c1a00000-0000-4000-8000-00000000000a', 'c1a00000-0000-4000-8000-000000000001', 'coffee_chat', '{"overall":5}', now()),
  ('c1a00000-0000-4000-8000-00000000000b', 'c1a00000-0000-4000-8000-000000000001', 'coffee_chat', '{"overall":1}', now()),
  ('c1a00000-0000-4000-8000-00000000000c', 'c1a00000-0000-4000-8000-000000000001', 'coffee_chat', '{"overall":1}', now()),
  ('c1a00000-0000-4000-8000-00000000000b', 'c1a00000-0000-4000-8000-000000000002', 'coffee_chat', '{"overall":5}', now()),
  ('c1a00000-0000-4000-8000-00000000000c', 'c1a00000-0000-4000-8000-000000000002', 'coffee_chat', '{"overall":5}', now());

do $$
declare
  v_max numeric;
  v_min numeric;
  v_adj numeric;
  v_raw numeric;
  v_off numeric;
  v_same int;
begin
  -- C1
  select max(adjusted_mean), min(adjusted_mean) into v_max, v_min
  from application_scores_adjusted('c1a00000-0000-4000-8000-0000000000c1', 'coffee_chat');
  if v_max > 5 or v_min < 1 then
    raise exception 'C1: adjusted means left the 1-5 scale (min %, max %)', v_min, v_max;
  end if;

  -- C2
  select adjusted_mean, raw_mean, adjustment into v_adj, v_raw, v_off
  from application_scores_adjusted('c1a00000-0000-4000-8000-0000000000c1', 'coffee_chat')
  where application_id = 'c1a00000-0000-4000-8000-00000000000a';
  if v_adj <> 5 then
    raise exception 'C2: expected A''s adjusted mean clamped to 5, got % — the fixture no longer exercises the clamp', v_adj;
  end if;

  -- C3
  if v_off <> v_adj - v_raw then
    raise exception 'C3: adjustment % is not adjusted % minus raw %', v_off, v_adj, v_raw;
  end if;

  -- C4
  insert into deliberation_votes (application_id, cycle_id, user_id, stage, score)
  select r.application_id, 'c1a00000-0000-4000-8000-0000000000c1', r.reviewer_id, r.stage, (r.scores ->> 'overall')::int
  from reviews r join applications a on a.id = r.application_id
  where a.cycle_id = 'c1a00000-0000-4000-8000-0000000000c1';

  select count(*) into v_same
  from application_scores_adjusted('c1a00000-0000-4000-8000-0000000000c1', 'coffee_chat') a
  join deliberation_scores_adjusted('c1a00000-0000-4000-8000-0000000000c1', 'coffee_chat') d
    using (application_id)
  where round(a.adjusted_mean, 2) = d.adjusted_mean and a.n_reviews = d.n_reviews;
  if v_same <> 3 then
    raise exception 'C4: rubric and vote scoring agree on % of 3 candidates', v_same;
  end if;
end;
$$;

rollback;
