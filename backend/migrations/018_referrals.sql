-- 018 — Staff referrals
--
-- A referral is a staff member's written endorsement of a single candidate.
-- Each staff member (admin or club member) gets exactly ONE referral per cycle;
-- the unique (cycle_id, author_id) constraint enforces that at the database so
-- the client cannot be tricked into writing a second one.
--
-- Referrals are surfaced on the Applicants screen during the application round
-- and hidden once the cycle advances past it — that gating is a UI concern; the
-- rows are kept for the record.

begin;

create table if not exists referrals (
  id             uuid primary key default gen_random_uuid(),
  cycle_id       uuid not null references cycles(id) on delete cascade,
  application_id uuid not null references applications(id) on delete cascade,
  author_id      uuid not null references users(id) on delete cascade,
  body           text not null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  -- One referral per staff member per cycle.
  unique (cycle_id, author_id),
  check (length(btrim(body)) > 0)
);

create index if not exists referrals_by_application_idx on referrals (application_id);
create index if not exists referrals_by_cycle_idx on referrals (cycle_id);

create trigger referrals_updated_at before update on referrals
  for each row execute function set_updated_at();

alter table referrals enable row level security;

-- Every staff member reads every referral: this powers the "referrals written
-- by other members" view, which shows who wrote each one.
create policy referrals_read_staff on referrals for select
  using (is_staff());

comment on policy referrals_read_staff on referrals is
  'Staff (admins and members) read all referrals across the cycle.';

-- A staff member writes, edits, and removes only their own referral. Combined
-- with the unique constraint, this caps each member at one referral per cycle.
create policy referrals_write_own on referrals for all
  using (author_id = auth.uid() and is_staff())
  with check (author_id = auth.uid() and is_staff());

comment on policy referrals_write_own on referrals is
  'Each staff member creates, edits, and deletes only their own referral.';

-- Admins may remove any referral (moderation).
create policy referrals_admin_all on referrals for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

comment on policy referrals_admin_all on referrals is
  'Admins moderate: read, edit, and delete any referral.';

commit;
