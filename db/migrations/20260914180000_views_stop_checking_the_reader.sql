-- Stage 4b: the scoring views stop checking who is reading; the name-masking
-- view goes.
--
-- review_scores and application_scores ended in `where is_staff()`. The Worker
-- reads both (data/scoring.ts, data/overview.ts), and so do three functions it
-- calls (reviewer_progress, application_scores_adjusted,
-- get_stage_deliberation_data). They returned rows to it only because the
-- stage-0 shim makes the service role count as staff — so dropping the shim in
-- 4c would have emptied the scoreboard, rankings and deliberation screens,
-- without an error. The filter goes; for the Worker nothing changes. A direct
-- connection (the SQL editor), which is_staff() treated as nobody, now sees
-- the rows too.
--
-- Safe only after 4a: a view reads with its owner's rights, bypassing RLS, so
-- without the filter these must be unreachable to client roles — which they
-- are, with no SELECT and no USAGE on schema public.
--
-- security_barrier goes too (CREATE OR REPLACE without WITH clears it). It
-- stopped RLS-limited readers from leaking rows through the view's filters;
-- there are no such readers now, and it only limited how the planner can push
-- the Worker's filters into the view.
--
-- reviewer_applications masked names for members reading the database
-- directly. Nothing has read it since stage 2 — name blinding is the Worker's
-- rule (namesVisible, server/src/authz/policies.ts) — so it is dropped.
--
-- db/schema.sql carries the same definitions.

begin;

drop view if exists reviewer_applications;

create or replace view review_scores as
with cat_counts as (
  select
    cycle_id,
    stage,
    count(*) as category_count,
    array_agg(key) as category_keys
  from round_categories
  group by cycle_id, stage
)
select
  r.id                as review_id,
  r.application_id,
  r.reviewer_id,
  r.stage,
  r.submitted_at,
  a.cycle_id,
  s.overall_score,
  s.scored_count,
  coalesce(cc.category_count, 0) as category_count,
  (
    coalesce(cc.category_count, 0) > 0
    and not exists (
      select 1
      from unnest(cc.category_keys) k
      where jsonb_typeof(r.scores -> k) is distinct from 'number'
    )
  ) as is_complete
from reviews r
join applications a on a.id = r.application_id
left join cat_counts cc on cc.cycle_id = a.cycle_id and cc.stage = r.stage
left join lateral (
  select
    avg((e.value)::numeric) as overall_score,
    count(*) as scored_count
  from jsonb_each(r.scores) e
  where jsonb_typeof(e.value) = 'number'
) s on true;

-- Only the Worker reads this (stage 4a); who may see scores is its rule
-- (requireStaff in server/src/data/scoring.ts). It used to filter on
-- is_staff(), which let the Worker through only via the stage-0 shim.
comment on view review_scores is
  'Per-review score metrics. Read by the Worker only; it decides who sees scores.';

create or replace view application_scores as
select
  rs.application_id,
  rs.cycle_id,
  rs.stage,
  count(*) filter (where rs.submitted_at is not null and rs.is_complete) as complete_reviews,
  count(*)                                                                as total_reviews,
  avg(rs.overall_score) filter (where rs.submitted_at is not null and rs.is_complete) as mean_score,
  min(rs.overall_score) filter (where rs.submitted_at is not null and rs.is_complete) as low_score,
  max(rs.overall_score) filter (where rs.submitted_at is not null and rs.is_complete) as high_score
from review_scores rs
group by rs.application_id, rs.cycle_id, rs.stage;

comment on view application_scores is
  'Aggregated application score metrics per stage. Read by the Worker only; it decides who sees scores.';

commit;
