-- ===========================================================================
-- Round sign-ups (#183).
--
-- Staff mark which rounds of a cycle they will take part in. A row means signed
-- up; withdrawing deletes it. The application round's sign-ups are the default
-- reviewer set for the pairwise generator, so the coverage it plans is based on
-- people who said they would do it.
--
-- `stage` is the event axis (all four rounds that need people), not the cohort
-- axis: Group Showcase and Final Round are signed up for separately. Decision
-- has nothing to sign up for.
--
-- Only the Worker reads or writes it, with the service key. Who may change what,
-- and until when, is server/src/data/roundSignups.ts. So, like every table since
-- stage 4, the client roles get no grant and RLS is on with no policies.
-- ===========================================================================

begin;

create table if not exists round_participants (
  cycle_id   uuid not null references cycles(id) on delete cascade,
  user_id    uuid not null references users(id) on delete cascade,
  stage      stage not null check (stage <> 'decision'),
  created_at timestamptz not null default now(),
  primary key (cycle_id, user_id, stage)
);

create index if not exists round_participants_user_idx on round_participants (user_id);

revoke all on table round_participants from public, anon, authenticated;
alter table round_participants enable row level security;

comment on table round_participants is
  'Staff signed up for a round of a cycle (#183). Row = signed up. Written only by the Worker.';

commit;
