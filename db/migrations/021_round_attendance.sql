-- 021 — Round-day attendance (check-in)
--
-- Admins run day-of check-in for the round rounds where applicants gather in
-- person: Coffee Chat and Group Showcase. A row here means "this applicant
-- arrived for this round" — presence is the signal, so undoing a check-in
-- deletes the row rather than flipping a flag. The unique (application_id,
-- stage) constraint caps it at one record per applicant per round at the
-- database, so a double-tap can never create two.
--
-- Attendance is an operational, admin-only concern: unlike referrals, club
-- members do not read or write it, so a single admin policy governs the table.

begin;

create table if not exists round_attendance (
  id             uuid primary key default gen_random_uuid(),
  cycle_id       uuid not null references cycles(id) on delete cascade,
  application_id uuid not null references applications(id) on delete cascade,
  stage          stage not null check (stage in ('coffee_chat', 'group_showcase')),
  checked_in_at  timestamptz not null default now(),
  -- Who tapped check-in, for the record. Kept even if that admin is later
  -- removed, so the timestamp never loses its meaning.
  checked_in_by  uuid references users(id) on delete set null,
  updated_at     timestamptz not null default now(),
  -- One check-in per applicant per round.
  unique (application_id, stage)
);

create index if not exists round_attendance_by_cycle_stage_idx
  on round_attendance (cycle_id, stage);

create trigger round_attendance_updated_at before update on round_attendance
  for each row execute function set_updated_at();

alter table round_attendance enable row level security;

-- Check-in is admin-only, matching the screen. One policy covers read and write.
create policy round_attendance_admin_all on round_attendance for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

comment on policy round_attendance_admin_all on round_attendance is
  'Admins read and record round-day attendance; nobody else touches it.';

commit;
