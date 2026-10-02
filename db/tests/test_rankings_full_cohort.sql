-- ===========================================================================
-- The Bruin Group ATS — application rankings over the full cohort
-- File: db/tests/test_rankings_full_cohort.sql
--
-- application_rankings() used to draw its pool from candidates still at stage
-- 'application'. Comparisons count only when both sides are in the pool, so
-- advancing a candidate also threw away every comparison they took part in, and
-- everyone left was re-solved over the leftovers and re-centred on a weaker
-- mean. Migration 20260921000000 ranks everyone who was in the round.
--
-- Six candidates, one pool, a complete round robin in which the
-- lexically-earlier candidate always wins — so the true order is A > B > C > D
-- > E > F. Then the top two advance to coffee chat.
--   K1. Nobody's score moves when others advance. The old pool re-centred the
--       remaining four on their own mean and every one of them rose.
--   K2. The advanced candidates are still ranked, with the scores they earned.
--       The old pool dropped them entirely.
--   K3. Rank is over the full cohort: C stays third, not first among the rest.
--   K4. A withdrawn candidate still leaves the output. Their comparisons are no
--       longer evidence the round stands behind.
-- ===========================================================================

begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('c0000000-0000-4000-8000-000000000001', 'rk.admin@bruingroup.org', '{"first_name":"RK","last_name":"Admin"}');

-- Staff roles are granted by promotion after signup (no allowlist).
update public.users set role = 'admin' where email = 'rk.admin@bruingroup.org';

-- Fixture writes go through as the service role, the way the Worker makes them.
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

insert into cycles (id, name, season, year, current_stage, current_phase,
                    applications_open_at, applications_close_at)
values ('c0000000-0000-4000-8000-0000000000c1', 'Rankings Cycle', 'spring', 2036, 'application', 'grading',
        now() - interval '9 days', now() - interval '2 days');

-- Ids ascend a..f so every pair satisfies the table's a < b check.
insert into applications (id, cycle_id, first_name, last_name, email, grad_year, standing, cohort, pool, majors, gpa, gpa_type)
select id, 'c0000000-0000-4000-8000-0000000000c1', 'Cand', n, lower(n) || '@rk.test', 2039, 'freshman', 'freshman', 'freshman', 'Econ', 3.5, 'high_school'
from (values ('c0000000-0000-4000-8000-00000000000a'::uuid, 'A'),
             ('c0000000-0000-4000-8000-00000000000b'::uuid, 'B'),
             ('c0000000-0000-4000-8000-00000000000c'::uuid, 'C'),
             ('c0000000-0000-4000-8000-00000000000d'::uuid, 'D'),
             ('c0000000-0000-4000-8000-00000000000e'::uuid, 'E'),
             ('c0000000-0000-4000-8000-00000000000f'::uuid, 'F')) v(id, n);

-- Complete round robin: 15 submitted comparisons, the earlier id always wins.
insert into pairwise_comparisons (cycle_id, reviewer_id, pool, application_a_id, application_b_id,
                                  winner_application_id, submitted_at)
select 'c0000000-0000-4000-8000-0000000000c1', 'c0000000-0000-4000-8000-000000000001', 'freshman',
       a.id, b.id, a.id, now()
from applications a
join applications b on a.id < b.id
where a.cycle_id = 'c0000000-0000-4000-8000-0000000000c1'
  and b.cycle_id = 'c0000000-0000-4000-8000-0000000000c1';

create temp table before_advance on commit drop as
select application_id, score, rank from application_rankings('c0000000-0000-4000-8000-0000000000c1');

-- The top two move on.
update applications set stage = 'coffee_chat'
where id in ('c0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000b');

create temp table after_advance on commit drop as
select application_id, score, rank from application_rankings('c0000000-0000-4000-8000-0000000000c1');

do $$
declare
  n_before  integer;
  n_after   integer;
  moved     integer;
  c_rank    integer;
begin
  select count(*) into n_before from before_advance;
  if n_before <> 6 then
    raise exception 'fixture: expected 6 ranked candidates before advancing, got %', n_before;
  end if;

  -- K1 first: it compares only candidates present in both snapshots, so it
  -- still reports the drift when the advanced ones were dropped as well, and the
  -- drift is the failure that actually misleads someone deciding who advances.
  -- K1: nobody's score moved.
  select count(*) into moved
  from before_advance b
  join after_advance a using (application_id)
  where abs(a.score - b.score) > 1e-12;
  if moved <> 0 then
    raise exception 'K1: % candidate score(s) changed when others advanced — the ranking is drifting', moved;
  end if;

  -- K2: the advanced candidates are still in the output.
  select count(*) into n_after from after_advance;
  if n_after <> 6 then
    raise exception 'K2: expected all 6 candidates ranked after advancing two, got % — advanced candidates were dropped', n_after;
  end if;

  -- K3: rank is over the full cohort.
  select rank into c_rank from after_advance
  where application_id = 'c0000000-0000-4000-8000-00000000000c';
  if c_rank <> 3 then
    raise exception 'K3: expected C to stay ranked 3rd of the full cohort, got %', c_rank;
  end if;
end;
$$;

-- K4: withdrawal still removes a candidate from the output.
update applications set status = 'withdrawn'
where id = 'c0000000-0000-4000-8000-00000000000f';

do $$
begin
  if exists (select 1 from application_rankings('c0000000-0000-4000-8000-0000000000c1')
             where application_id = 'c0000000-0000-4000-8000-00000000000f') then
    raise exception 'K4: a withdrawn candidate is still being ranked';
  end if;
end;
$$;

rollback;
