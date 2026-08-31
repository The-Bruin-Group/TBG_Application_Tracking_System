-- 025 — Staff read access on round attendance
--
-- Allows authenticated staff members (both admins and members) to view
-- round attendance records (e.g. check-in status on the Groups screen).
-- Write permissions (check-in / undo) remain strictly admin-only.

begin;

drop policy if exists round_attendance_admin_all on round_attendance;

-- Admins retain full read/write access
create policy round_attendance_admin_all on round_attendance for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

-- Staff (admins and members) can read check-in records
create policy round_attendance_staff_read on round_attendance for select
  using (is_staff());

comment on policy round_attendance_staff_read on round_attendance is
  'Staff (admins and members) can read round attendance records to see candidate arrival status.';

commit;
