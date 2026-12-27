-- ===========================================================================
-- Remember which look-alike applications are different people (#178).
--
-- The Worker warns admins when two applications in a cycle share a UCLA
-- username, phone number or name. It works that out on every read, so the only
-- thing to store is an admin saying "not a duplicate".
-- ===========================================================================

create table if not exists duplicate_dismissals (
  application_a_id uuid not null references applications(id) on delete cascade,
  application_b_id uuid not null references applications(id) on delete cascade,
  dismissed_by     uuid references users(id) on delete set null,
  created_at       timestamptz not null default now(),
  primary key (application_a_id, application_b_id),
  -- One spelling per pair, so it cannot be recorded twice the other way round.
  constraint duplicate_dismissals_ordered_ck check (application_a_id < application_b_id)
);

create index if not exists duplicate_dismissals_b_idx on duplicate_dismissals (application_b_id);
create index if not exists duplicate_dismissals_dismissed_by_idx on duplicate_dismissals (dismissed_by);

revoke all on table duplicate_dismissals from public, anon, authenticated;
alter table duplicate_dismissals enable row level security;

comment on table duplicate_dismissals is
  'Pairs of applications an admin marked as different people (#178). Row = hidden from the duplicate warnings. Written only by the Worker.';
