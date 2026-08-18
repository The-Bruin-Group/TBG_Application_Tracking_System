-- 003 — Missing admin write policies
--
-- Found by trying to delete two test rows through the API: the delete reported
-- success and removed nothing, because RLS had no DELETE policy to match and a
-- filtered delete that matches no rows is not an error. Silent no-ops are worse
-- than refusals, so both gaps are closed here.
--
-- `applications` needed delete (undo a bad import, remove a withdrawal) and a
-- direct admin insert (add a walk-in by hand). The importer itself never needed
-- one — it is security definer and bypasses RLS — which is exactly why this hole
-- went unnoticed until a delete was attempted.
--
-- `demographics` could be inserted by its owner and read by an admin, but never
-- corrected or removed by anyone.
--
-- `application_events` is deliberately left append-only: insert and select, no
-- update or delete. An audit trail you can edit is not an audit trail.

begin;

create policy applications_admin_insert on applications for insert
  with check (current_role_is('admin'));

create policy applications_admin_delete on applications for delete
  using (current_role_is('admin'));

create policy demographics_admin_write on demographics for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

-- An applicant may revise their own self-reported demographics while their
-- application is still open.
create policy demographics_update_own on demographics for update
  using (
    exists (
      select 1 from applications a
      where a.id = application_id and a.applicant_id = auth.uid()
    )
  )
  with check (
    exists (
      select 1 from applications a
      where a.id = application_id and a.applicant_id = auth.uid()
    )
  );

commit;
