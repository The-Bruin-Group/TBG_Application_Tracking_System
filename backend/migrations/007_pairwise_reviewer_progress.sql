-- 007 — Pairwise reviewer progress
--
-- The scoreboard's reviewer_progress() answers "who is behind, and whose scale
-- is off" for the rubric rounds (coffee chat onward), where reviewers give 1-5
-- scores. It says nothing useful about the resume round, which is decided by
-- name-blind pairwise comparison instead of absolute scores — there is no mean
-- to average, only comparisons assigned and comparisons submitted.
--
-- This adds the pairwise equivalent: per reviewer, how many comparisons they
-- were assigned, how many they have submitted, and how many are still open.
-- Everything comes from pairwise_comparisons, where a row is an assignment
-- (assigned_at) that becomes a submission once submitted_at is set. No mean
-- score, because none exists in this round.

begin;

create or replace function pairwise_reviewer_progress(p_cycle uuid)
returns table (
  reviewer_id      uuid,
  full_name        text,
  email            text,
  role             role,
  assigned         integer,
  submitted        integer,
  open             integer,
  last_activity_at timestamptz
)
language sql stable security definer set search_path = public as $$
  select
    u.id,
    u.full_name,
    u.email::text,
    u.role,
    count(c.id)::integer,
    count(*) filter (where c.submitted_at is not null)::integer,
    count(*) filter (where c.submitted_at is null)::integer,
    max(c.submitted_at)
  from pairwise_comparisons c
  join users u on u.id = c.reviewer_id
  where c.cycle_id = p_cycle
    and is_staff()
  group by u.id, u.full_name, u.email, u.role
  order by u.full_name;
$$;

revoke all on function pairwise_reviewer_progress(uuid) from public, anon;
grant execute on function pairwise_reviewer_progress(uuid) to authenticated;

commit;
