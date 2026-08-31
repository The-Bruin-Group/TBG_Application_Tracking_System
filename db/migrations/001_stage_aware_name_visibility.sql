-- 001 — Stage-aware name visibility for reviewers
--
-- Members must not see applicant names during the resume round, because that
-- round is decided by name-blind pairwise comparison. From the coffee chat
-- onward they meet the candidates in person, so names are theirs to see.
--
-- RLS filters rows, not columns, so the enforcement is a two-part change:
--
--   1. Members lose their SELECT policy on `applications` entirely. Without it
--      a member could read first_name/email straight off the table and undo the
--      blinding, which is exactly what the old `is_staff()` policy allowed.
--   2. They read `reviewer_applications` instead — a view owned by the migration
--      role, so it bypasses RLS and re-implements access control itself,
--      masking the identifying columns while the cycle sits at 'application'.
--
-- Admins keep direct table access throughout; they run the cycle and already
-- see demographics.

begin;

-- ---------------------------------------------------------------------------
-- Is the club's active round one where reviewers may see names?
-- ---------------------------------------------------------------------------

create or replace function reviewer_may_see_names() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select current_stage <> 'application' from cycles where is_active limit 1),
    false  -- no active cycle: assume blind, never leak by default
  );
$$;

comment on function reviewer_may_see_names() is
  'False while the active cycle is at the resume round, when review is name-blind.';

-- ---------------------------------------------------------------------------
-- Members read this instead of the table
-- ---------------------------------------------------------------------------

-- security_barrier stops a cleverly-written predicate from leaking a masked
-- column through an error message or a function called on the raw row.
create or replace view reviewer_applications with (security_barrier = true) as
select
  a.id,
  a.cycle_id,
  a.pool,
  a.grad_year,
  a.standing,
  a.majors,
  a.minor,
  a.gpa,
  a.gpa_type,
  a.hear_about,
  a.stage,
  a.status,
  a.submitted_at,
  -- Stable pseudonym for the pairwise screens, derived from the id so two
  -- reviewers discussing "Candidate 4f2a" mean the same person.
  'Candidate ' || upper(right(a.id::text, 4)) as display_code,
  case when reviewer_may_see_names() then a.first_name end as first_name,
  case when reviewer_may_see_names() then a.last_name  end as last_name,
  case when reviewer_may_see_names() then a.full_name  end as full_name,
  case when reviewer_may_see_names() then a.email      end as email,
  case when reviewer_may_see_names() then a.phone      end as phone,
  reviewer_may_see_names() as names_visible
from applications a
where is_staff();

comment on view reviewer_applications is
  'Reviewer-facing applications. Identifying columns are null during the resume round.';

grant select on reviewer_applications to authenticated;

-- ---------------------------------------------------------------------------
-- Close the direct path
-- ---------------------------------------------------------------------------

-- Was: applicant_id = auth.uid() or is_staff()  — the is_staff() half is what
-- let a member read names during the blind round.
drop policy if exists applications_self on applications;

create policy applications_self on applications for select
  using (applicant_id = auth.uid() or current_role_is('admin'));

-- Same leak by a different route: the users table carries every applicant's
-- name and email. Members see staff at all times, and applicants only once the
-- round allows names.
drop policy if exists users_read on users;

create policy users_read on users for select
  using (
    id = auth.uid()
    or current_role_is('admin')
    or (is_staff() and role <> 'applicant')
    or (is_staff() and reviewer_may_see_names())
  );

commit;
