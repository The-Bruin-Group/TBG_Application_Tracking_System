-- ===========================================================================
-- Deliberation flags (#165).
--
-- An admin can flag a candidate during deliberation (a conflict of interest, a
-- revisit before decisions are final). A flag is bare: a row means flagged,
-- clearing it deletes the row. It belongs to one round: `stage` is the cohort
-- stage being deliberated, so a Coffee Chat flag does not follow the candidate
-- into Group Showcase. Flags warn, they never block a decision — the bulk
-- confirm dialog names flagged candidates.
--
-- Only the Worker reads or writes it, with the service key: set and clear are
-- admin-only (server/src/data/deliberation.ts setFlag), and every change is
-- recorded in application_events. So, like every table since stage 4, the
-- client roles get no grant and RLS is on with no policies (test_table_grants
-- W1, W7, W10).
-- ===========================================================================

begin;

create table if not exists deliberation_flags (
  id             uuid primary key default gen_random_uuid(),
  cycle_id       uuid not null references cycles(id) on delete cascade,
  application_id uuid not null references applications(id) on delete cascade,
  stage          stage not null,
  flagged_by     uuid references users(id) on delete set null,
  created_at     timestamptz not null default now(),
  unique (application_id, stage)
);

create index if not exists deliberation_flags_cycle_stage_idx on deliberation_flags (cycle_id, stage);

revoke all on table deliberation_flags from public, anon, authenticated;
alter table deliberation_flags enable row level security;

comment on table deliberation_flags is
  'Admin flags on candidates during one round''s deliberation (#165). Row = flagged. Written only by the Worker.';

commit;
