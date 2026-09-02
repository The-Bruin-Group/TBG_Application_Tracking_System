-- 045 — Pool-scoped pairwise reviewer progress
--
-- pairwise_reviewer_progress() answered "who is behind in the resume round"
-- cycle-wide. The Applicant Rankings screen needs the same per-reviewer
-- assigned/submitted numbers but scoped to the pool the admin is filtering to,
-- and until now it recomputed them in TypeScript from raw pairwise_comparisons
-- rows — a second implementation that drifts from this one under a pool filter.
--
-- Add an optional p_pool (null = whole cycle, unchanged for existing callers)
-- so both screens can read the same function. pairwise_comparisons.pool is the
-- pool the comparison was drawn in, so the filter is a simple predicate. The
-- default keeps the old one-argument call site (Team, Graders) working as-is.

begin;

create or replace function pairwise_reviewer_progress(
  p_cycle uuid,
  p_pool  applicant_pool default null
)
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
    and (p_pool is null or c.pool = p_pool)
    and is_staff()
  group by u.id, u.full_name, u.email, u.role
  order by u.full_name;
$$;

revoke all on function pairwise_reviewer_progress(uuid, applicant_pool) from public, anon;
grant execute on function pairwise_reviewer_progress(uuid, applicant_pool) to authenticated;

commit;
