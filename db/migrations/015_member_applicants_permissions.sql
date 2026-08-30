-- 015 — Grant member read permissions on applications and review assignments
--
-- Enables club members to view the Applicants directory, inspect applicant
-- stages and scores, and review assigned reviewers.
--
-- 1. `applications` table: update `applications_self` policy so authenticated staff
--    (members and admins) can SELECT all applications for the cycle.
-- 2. `review_assignments` table: update `review_assignments_read` policy so staff
--    can SELECT review assignments across all applicants to resolve reviewer avatars.

begin;

-- Update applications SELECT policy for staff read access
drop policy if exists applications_self on applications;

create policy applications_self on applications for select
  using (applicant_id = auth.uid() or is_staff());

comment on policy applications_self on applications is
  'Applicants read their own submission; staff (admins and members) read all applications.';

-- Update review assignments SELECT policy for staff read access
drop policy if exists review_assignments_read on review_assignments;

create policy review_assignments_read on review_assignments for select
  using (is_staff() or reviewer_id = auth.uid());

comment on policy review_assignments_read on review_assignments is
  'Staff read all review assignments; individual reviewers read their own.';

commit;
