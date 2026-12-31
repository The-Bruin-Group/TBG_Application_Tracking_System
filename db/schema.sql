-- The Bruin Group — Applicant Tracking System
-- Postgres / Supabase schema.
--
-- Enum values are spelled exactly as the TypeScript union types in
-- client/src/types/index.ts, aligning seamlessly with backend models without
-- translating anything. Same for column names: snake_case throughout, matching
-- the client schema definitions.
--
-- Everything is scoped to a cycle. Without that, next year's applicants collide
-- with this year's and "how many people were in the coffee chat round" stops
-- having a single answer.

create extension if not exists pgcrypto;
create extension if not exists citext;

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------

create type role              as enum ('admin', 'member', 'applicant');
create type stage             as enum ('application', 'coffee_chat', 'group_showcase', 'final_round', 'decision');
create type application_status as enum ('in_progress', 'accepted', 'rejected', 'withdrawn');
create type applicant_pool    as enum ('freshman', 'sophomore_plus');
create type standing          as enum ('freshman', 'sophomore', 'junior', 'senior');
create type grade_cohort      as enum ('freshman', 'sophomore', 'junior_transfer', 'junior', 'senior');
create type gpa_type          as enum ('high_school', 'college');
create type hear_about        as enum ('friend', 'tbg_event', 'eaf', 'social_media', 'other');
create type season            as enum ('fall', 'winter', 'spring');

-- One row per file an applicant uploads. `name_blocked_resume` is the only
-- document a name-blind reviewer is ever allowed to fetch.
create type document_kind     as enum ('resume', 'name_blocked_resume', 'headshot');

-- Whether a document's file is in the bucket. Everything uploaded through the
-- applicant portal is 'ready' immediately; 'pending' and 'failed' survive only on
-- rows from the retired spreadsheet import, whose files came from Google Drive.
create type document_sync_status as enum ('pending', 'ready', 'failed');

create type pairwise_reason   as enum ('resume', 'why_tbg', 'why_consulting', 'overall');

-- A group is single-pool by default; 'mixed' exists for the leftover case in
-- the coffee chat rules — freshmen and sophomore+ pooled together only once
-- neither pool can fill a group on its own.
create type group_pool        as enum ('freshman', 'sophomore_plus', 'mixed');

-- Each cycle moves through phases within its current_stage: 'setup' (groups
-- being formed), 'grading' (reviewers submit rubric scores), 'deliberation'
-- (members cast bias-adjusted votes), and 'closed'.
create type round_phase        as enum ('setup', 'grading', 'deliberation', 'closed');

-- ---------------------------------------------------------------------------
-- Shared helpers
-- ---------------------------------------------------------------------------

create or replace function set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- People
-- ---------------------------------------------------------------------------

-- Mirrors auth.users. `role` is the authorization source of truth; the
-- client-side gate in App.tsx is cosmetic and must not be trusted.
create table users (
  id          uuid primary key references auth.users(id) on delete cascade,
  first_name  text not null,
  last_name   text not null,
  -- btrim so a mononym (empty last_name) is "Cher", not "Cher ".
  full_name   text generated always as (btrim(first_name || ' ' || last_name)) stored,
  email       citext not null unique,
  -- No longer collected (#178); kept for accounts that gave one.
  ucla_uid    varchar(9) unique check (ucla_uid ~ '^[0-9]{9}$'),
  role        role not null default 'applicant',
  -- Object name in the private `avatars` bucket: staff/{id}.{png|jpg|webp},
  -- written only by the Worker (server/src/data/avatars.ts).
  avatar_path text,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index users_role_idx on users (role) where is_active;

create trigger users_updated_at before update on users
  for each row execute function set_updated_at();

-- Who may change a role or deactivate an account is the Worker's rule
-- (server/src/data/team.ts, requireAdmin): since stage 3d only the Worker and
-- the signup trigger write users. The last-active-admin rule below stays — it
-- is about the data, not about who is writing.

-- At least one active admin must always remain: demoting, deactivating or
-- deleting the last one would leave nobody able to promote anyone again. A rule
-- about the table's state rather than the caller, so it covers every path,
-- hand-written SQL included. The advisory lock serializes concurrent demotions
-- of the last two admins. See migration 20260911150000.
create or replace function ensure_an_active_admin_remains() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtext('users.keep_an_active_admin'));

  if not exists (select 1 from users where role = 'admin' and is_active) then
    raise exception 'at least one active admin must remain'
      using errcode = '23514',
            hint = 'Promote another member to admin first.';
  end if;

  return null;
end;
$$;

drop trigger if exists users_keep_an_active_admin on users;
create trigger users_keep_an_active_admin
  after update of role, is_active or delete on users
  for each row
  when (old.role = 'admin' and old.is_active)
  execute function ensure_an_active_admin_remains();


-- ---------------------------------------------------------------------------
-- Cycles
-- ---------------------------------------------------------------------------

-- `current_stage` is the round the club as a whole is running. Group Showcase
-- and Final Round run as one round, `group_showcase`, exactly as they are one
-- cohort on `applications.stage`; `final_round` survives only to tell the
-- interviews' reviews, rubric and sign-ups apart from the showcase's.
create table cycles (
  id                    uuid primary key default gen_random_uuid(),
  name                  text not null,
  season                season not null,
  year                  smallint not null,
  current_stage         stage not null default 'application',
  current_phase         round_phase not null default 'setup',
  applications_open_at  timestamptz not null,
  applications_close_at timestamptz not null,
  round_started_at      timestamptz,
  round_ends_at         timestamptz,
  decisions_release_at  timestamptz,
  field_config          jsonb not null default '{}'::jsonb,
  is_active             boolean not null default false,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  -- Whether applicants can see and book interview times.
  interviews_open       boolean not null default false,
  -- Unused: interviews no longer limit interviewers. To be dropped.
  interviewers_min      smallint not null default 1,
  interviewers_max      smallint not null default 5,
  -- Whether applicants can see and pick the sessions of each kind.
  coffee_chats_open     boolean not null default false,
  makeups_open          boolean not null default false,
  showcases_open        boolean not null default false,
  -- The application form's steps and the order of everything in them
  -- (server/src/lib/formLayout.ts). Null means the standard three steps.
  form_layout           jsonb,
  constraint cycles_interviewers_check
    check (interviewers_min >= 1 and interviewers_min <= interviewers_max and interviewers_max <= 5),
  constraint cycles_round_ck check (current_stage <> 'final_round'),
  unique (season, year)
);

-- Exactly one cycle can be the live one at a time.
create unique index cycles_single_active_idx on cycles ((true)) where is_active;

create trigger cycles_updated_at before update on cycles
  for each row execute function set_updated_at();

-- Moving a cycle to a new stage always resets it to the 'setup' phase, so a new
-- round never inherits the previous round's grading/deliberation state.
create or replace function reset_phase_on_stage_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.current_stage is distinct from old.current_stage then
    new.current_phase := 'setup';
  end if;
  return new;
end;
$$;

create trigger reset_phase_on_stage_change_trg
  before update on cycles
  for each row execute function reset_phase_on_stage_change();

-- ---------------------------------------------------------------------------
-- Written prompts
-- ---------------------------------------------------------------------------

-- Your question numbering (0 why tbg, 1 why consulting, 2 fun, 3 additional
-- comments) becomes `position` — display order only. `key` is the stable
-- identifier scores and reason tags reference, so rewording a prompt or
-- reordering the form never orphans a score.
--
-- `is_scored` is what lets the fun question and the additional comments live in
-- this table without implying a reviewer has to grade them.
create table questions (
  id         uuid primary key default gen_random_uuid(),
  cycle_id   uuid not null references cycles(id) on delete cascade,
  key        text not null check (key ~ '^[a-z0-9_]+$'),
  position   smallint not null,
  prompt     text not null,
  help_text  text,
  is_scored  boolean not null default true,
  -- Whether a name-blind reviewer may read the answer. Independent of
  -- is_scored, which decides whether it is graded: the fun prompt is unscored
  -- and still read in the blind round; additional comments must not be.
  blind_visible boolean not null default true,
  is_required boolean not null default true,
  word_limit smallint,
  type       text not null default 'text' check (type in ('text', 'short_text', 'multiple_choice', 'checkbox', 'dropdown', 'link', 'date')),
  options    jsonb not null default '[]'::jsonb,
  -- Set when an answered question is taken off the form: applicants no longer see
  -- it, and reviewers can still read the answers it has.
  archived_at timestamptz,
  unique (cycle_id, key),
  unique (cycle_id, position)
);

-- ---------------------------------------------------------------------------
-- Applications
-- ---------------------------------------------------------------------------

-- One application per person per cycle. `pool` is stored rather than derived
-- from grad_year at read time, because the coffee chat grouping rules depend on
-- it and the derivation changes between a fall and a winter cycle.
create table applications (
  id                  uuid primary key default gen_random_uuid(),
  cycle_id            uuid not null references cycles(id) on delete cascade,
  applicant_id        uuid not null references users(id) on delete cascade,

  first_name          text not null,
  middle_name         text,
  last_name           text not null,
  full_name           text generated always as (
                        first_name || ' ' ||
                        coalesce(middle_name || ' ', '') ||
                        last_name
                      ) stored,
  email               citext not null,
  phone               text,
  ucla_uid            varchar(9) check (ucla_uid ~ '^[0-9]{9}$'),

  grad_year           smallint not null,
  standing            standing not null,
  cohort              grade_cohort not null,
  pool                applicant_pool not null,
  majors              text not null,
  minor               text,
  -- Null means the applicant reported no GPA, never zero. The check admits a
  -- null (`null >= 0` is null, not false), so a reported GPA is still held to
  -- the range and only an absent one is exempt. 4.00, not 4.30: this column is
  -- compared across candidates, so it holds one scale. See migrations
  -- 20260927000000_nullable_gpa.sql and 20260927000100_gpa_cap_four.sql.
  gpa                 numeric(3,2) constraint applications_gpa_range check (gpa >= 0 and gpa <= 4.00),
  gpa_type            gpa_type not null,
  hear_about          hear_about[] not null default '{}',

  -- COHORT stage. Group Showcase and Final Round are one gate here: a candidate
  -- is never cut between them (the cut is made on their combined performance),
  -- so their membership is identical and lives at `group_showcase`. An
  -- application therefore never sits at `final_round` -- that value survives only
  -- as a cycle phase and a review track. See db/migrations/010.
  stage               stage not null default 'application',
  status              application_status not null default 'in_progress',

  submitted_at        timestamptz,
  decision_notified_at timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  unique (cycle_id, applicant_id),
  -- Admin writes go straight to this table, so the invariant is held here, not
  -- in application code.
  constraint applications_cohort_stage_ck check (stage <> 'final_round')
);

create index applications_cycle_stage_idx  on applications (cycle_id, stage, status);
create index applications_cycle_pool_idx   on applications (cycle_id, pool);
create index applications_applicant_idx    on applications (applicant_id);
create unique index applications_cycle_ucla_uid_idx on applications (cycle_id, ucla_uid);
create index if not exists applications_cycle_fullname_idx on applications (cycle_id, full_name);

create trigger applications_updated_at before update on applications
  for each row execute function set_updated_at();

create function derive_grade_cohort(p_standing standing, p_grad_year smallint, p_ref_year smallint)
returns grade_cohort language sql immutable as $$
  select case p_standing
    when 'freshman' then case when p_grad_year <= p_ref_year + 2
                              then 'junior_transfer'::grade_cohort
                              else 'freshman'::grade_cohort end
    when 'sophomore' then 'sophomore'::grade_cohort
    when 'junior'    then 'junior'::grade_cohort
    when 'senior'    then 'senior'::grade_cohort
  end;
$$;

create function derive_applicant_pool(p_cohort grade_cohort) returns applicant_pool
language sql immutable as $$
  select case when p_cohort='freshman' then 'freshman'::applicant_pool
              else 'sophomore_plus'::applicant_pool end;
$$;

-- Only the Worker writes applications (stage 3d revoked client writes), and it
-- decides who may change stage, status, pool, cycle or applicant
-- (server/src/data/applications.ts); the protect_application_* triggers that
-- policed browser writes are gone.
create function sync_application_cohort_pool() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_ref_year smallint;
  v_cohort grade_cohort;
begin
  if tg_op='UPDATE'
     and new.standing  is not distinct from old.standing
     and new.grad_year is not distinct from old.grad_year
     and new.cycle_id  is not distinct from old.cycle_id then
    return new;
  end if;
  select year into v_ref_year from cycles where id = new.cycle_id;
  v_cohort := derive_grade_cohort(new.standing, new.grad_year, v_ref_year);
  new.cohort := v_cohort;
  new.pool   := derive_applicant_pool(v_cohort);
  return new;
end;
$$;

create trigger sync_application_cohort_pool_trg
  before insert or update on applications
  for each row execute function sync_application_cohort_pool();

-- Answers keyed by question, never by array position. A positional array breaks
-- the moment a prompt is inserted or reordered between cycles.
create table application_responses (
  application_id uuid not null references applications(id) on delete cascade,
  question_id    uuid not null references questions(id) on delete cascade,
  answer         jsonb not null default '""'::jsonb,
  word_count     integer not null default 0,
  updated_at     timestamptz not null default now(),
  primary key (application_id, question_id)
);

create or replace function compute_word_count()
returns trigger as $$
declare
    v_text text;
begin
    -- Only written (text) answers have a word count. Choice-type answers are
    -- stored as JSON strings/arrays; anything that isn't a JSON string counts 0.
    v_text := case when jsonb_typeof(new.answer) = 'string' then new.answer #>> '{}' end;
    if v_text is null or btrim(v_text) = '' then
        new.word_count := 0;
    else
        new.word_count := coalesce(array_length(regexp_split_to_array(btrim(v_text), '\s+'), 1), 0);
    end if;
    return new;
end;
$$ language plpgsql;

create trigger trg_compute_word_count
before insert or update on application_responses
for each row
execute function compute_word_count();

-- The blob-storage mapping: the row is the document_id, `storage_path` points
-- into the Supabase bucket. One document of each kind per application.
create table documents (
  id             uuid primary key default gen_random_uuid(),
  application_id uuid not null references applications(id) on delete cascade,
  kind           document_kind not null,
  -- Always a path INTO the bucket, `{application_id}/{kind}.{ext}` — never an
  -- external URL. The Worker signs a URL for this path only after checking it
  -- belongs to the application (storagePathBelongsTo in server/src/authz/
  -- policies.ts). It is written at insert time even while sync_status is
  -- 'pending', so it is right the moment the object appears.
  storage_path   text not null,
  filename       text not null,
  content_type   text not null,
  -- Null until an asynchronous import lands the bytes; the check below still
  -- constrains real sizes, because a check evaluates to NULL (and passes) for a
  -- NULL input. documents_ready_has_size is what forbids a 'ready' row with no
  -- size.
  byte_size      integer check (byte_size > 0),
  uploaded_at    timestamptz not null default now(),
  sync_status    document_sync_status not null default 'ready',
  -- Drive file id, from the retired import; null for a direct portal upload.
  source_file_id text,
  sync_attempts  smallint not null default 0,
  sync_error     text,
  synced_at      timestamptz,
  unique (application_id, kind),
  constraint documents_ready_has_size
    check (sync_status <> 'ready' or (byte_size is not null and byte_size > 0))
);

create index documents_application_idx on documents (application_id);
create index if not exists documents_app_kind_idx on documents (application_id, kind);

-- Partial: rows the retired import never finished. Nothing in the app scans it now.
create index documents_sync_pending_idx on documents (sync_status, uploaded_at)
  where sync_status <> 'ready';

-- ---------------------------------------------------------------------------
-- Reviews — the one table behind every "comments" list in your notes
-- ---------------------------------------------------------------------------

-- Your notes store comments twice: on the application ([tbg member: comments])
-- and again on the member (ArrayOfCommentsCoffeeChat keyed by application).
-- Those are the same fact read from two directions, so it is one table plus two
-- indexes. Duplicating it guarantees the two copies eventually disagree.
--
-- `scores` and `note_fields` are jsonb keyed by the category and note-field ids
-- in ROUND_CONFIG. Keeping them as documents rather
-- than columns is what makes this table round-agnostic: a resume screen scores
-- resume/why_tbg/why_consulting, a final round scores structure/analysis/
-- business/communication, and neither needs a schema change.
create table reviews (
  id             uuid primary key default gen_random_uuid(),
  application_id uuid not null references applications(id) on delete cascade,
  reviewer_id    uuid not null references users(id) on delete restrict,
  stage          stage not null,
  scores         jsonb not null default '{}'::jsonb,
  note_fields    jsonb not null default '{}'::jsonb,
  submitted_at   timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (application_id, reviewer_id, stage),
  check (jsonb_typeof(scores) = 'object'),
  check (jsonb_typeof(note_fields) = 'object')
);

-- "everything written about this candidate" and "everything this member wrote"
create index reviews_by_application_idx on reviews (application_id, stage);
create index reviews_by_reviewer_idx    on reviews (reviewer_id, stage, submitted_at);

create trigger reviews_updated_at before update on reviews
  for each row execute function set_updated_at();

-- Every score is an integer 1–5. Enforced here so a bad client cannot poison
-- the calibration numbers on the scoreboard.
create or replace function check_review_scores() returns trigger
language plpgsql as $$
declare
  v jsonb;
begin
  for v in select value from jsonb_each(new.scores) loop
    if jsonb_typeof(v) = 'null' then
      continue;  -- unscored category, allowed on a draft
    end if;
    if jsonb_typeof(v) <> 'number' or (v::numeric) not in (1, 2, 3, 4, 5) then
      raise exception 'review scores must be integers 1-5 or null, got %', v;
    end if;
  end loop;
  return new;
end;
$$;

create trigger reviews_score_range before insert or update on reviews
  for each row execute function check_review_scores();

-- A staff member's written endorsement of one candidate. Each staff member may
-- refer any number of candidates, one referral per candidate (the unique
-- constraint below — migration 038 lifted 018's one-per-cycle cap); surfaced on
-- the Applicants screen during the application round.
create table referrals (
  id             uuid primary key default gen_random_uuid(),
  cycle_id       uuid not null references cycles(id) on delete cascade,
  application_id uuid not null references applications(id) on delete cascade,
  author_id      uuid not null references users(id) on delete cascade,
  body           text not null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  -- Named to match migration 038, which a migrated database carries.
  constraint referrals_application_id_author_id_key unique (application_id, author_id),
  check (length(btrim(body)) > 0)
);

create index referrals_by_application_idx on referrals (application_id);
create index referrals_by_cycle_idx       on referrals (cycle_id);

create trigger referrals_updated_at before update on referrals
  for each row execute function set_updated_at();

-- Which members are responsible for which applications, per round. The
-- application-stage assignments are generated as pairwise comparisons below;
-- this table covers the interview rounds.
create table review_assignments (
  application_id uuid not null references applications(id) on delete cascade,
  reviewer_id    uuid not null references users(id) on delete cascade,
  stage          stage not null,
  assigned_at    timestamptz not null default now(),
  primary key (application_id, reviewer_id, stage)
);

create index review_assignments_reviewer_idx on review_assignments (reviewer_id, stage);

-- ---------------------------------------------------------------------------
-- Name-blind pairwise comparison (application round)
-- ---------------------------------------------------------------------------

-- Pairs are stored with the two ids ordered, so (A,B) and (B,A) cannot both
-- exist and the coverage graph stays honest.
create table pairwise_comparisons (
  id                    uuid primary key default gen_random_uuid(),
  cycle_id              uuid not null references cycles(id) on delete cascade,
  reviewer_id           uuid not null references users(id) on delete cascade,
  pool                  applicant_pool not null,
  application_a_id      uuid not null references applications(id) on delete cascade,
  application_b_id      uuid not null references applications(id) on delete cascade,
  winner_application_id uuid references applications(id) on delete cascade,
  reason_tags           pairwise_reason[] not null default '{}',
  notes                 text not null default '',
  assigned_at           timestamptz not null default now(),
  submitted_at          timestamptz,

  check (application_a_id < application_b_id),
  check (
    winner_application_id is null
    or winner_application_id in (application_a_id, application_b_id)
  ),
  check (submitted_at is null or winner_application_id is not null),
  unique (reviewer_id, application_a_id, application_b_id)
);

create index pairwise_by_reviewer_idx on pairwise_comparisons (reviewer_id, submitted_at);
create index pairwise_by_pool_idx     on pairwise_comparisons (cycle_id, pool, submitted_at);
create index pairwise_by_a_idx        on pairwise_comparisons (application_a_id);
create index pairwise_by_b_idx        on pairwise_comparisons (application_b_id);
create index if not exists pairwise_comparisons_cycle_idx on pairwise_comparisons (cycle_id);

-- Rankings are not a table. The Bradley-Terry fit is cheap at this pool size
-- and stale rankings are worse than none, so compute it on read in the API.
-- Promote it to a materialized view only if the comparison count makes that hurt.

-- Which phase lets a review or comparison be written, and which fields a
-- reviewer may change, are the Worker's rules (server/src/authz/phase.ts,
-- data/reviews.ts, data/pairwise.ts). Since stage 3d only the Worker writes
-- these tables, so the phase and immutable-field triggers are gone.

-- ---------------------------------------------------------------------------
-- Coffee chat and group showcase grouping
-- ---------------------------------------------------------------------------

-- Both rounds group PNMs randomly, so both use these tables; the difference is
-- only that coffee chat groups respect the pool rules and the showcase does not.
--
-- Rules encoded here:
--   * capacity defaults to 5 and is enforced by trigger
--   * `pool` is 'freshman' or 'sophomore_plus' normally, and 'mixed' only for
--     the leftover group formed once neither pool can fill one alone
create table pnm_groups (
  id           uuid primary key default gen_random_uuid(),
  cycle_id     uuid not null references cycles(id) on delete cascade,
  stage        stage not null check (stage in ('coffee_chat', 'group_showcase')),
  label        text not null,
  pool         group_pool not null,
  capacity     smallint not null default 5 check (capacity > 0),
  scheduled_at timestamptz,
  location     text,
  created_at   timestamptz not null default now(),
  -- An extra group for people who missed the round (#175), added after the draw.
  is_makeup    boolean not null default false,
  -- The session it meets in, where the round has them. scheduled_at is then the
  -- session's time, which never changes; its place is read from the session.
  session_id   uuid,
  unique (cycle_id, stage, label),
  -- lets group_members carry stage and stay consistent with its parent
  unique (id, stage)
);

-- One group per applicant per round, guaranteed by the composite key rather
-- than by application code.
create table pnm_group_members (
  group_id       uuid not null,
  stage          stage not null,
  application_id uuid not null references applications(id) on delete cascade,
  primary key (group_id, application_id),
  unique (stage, application_id),
  foreign key (group_id, stage) references pnm_groups(id, stage) on delete cascade
);

create index if not exists pnm_group_members_app_idx on pnm_group_members (application_id);

-- The TBG members running a given group.
create table pnm_group_hosts (
  group_id  uuid not null references pnm_groups(id) on delete cascade,
  member_id uuid not null references users(id) on delete cascade,
  primary key (group_id, member_id)
);

-- What each grader wrote about a showcase group as a whole. One note per grader
-- per group, only ever written by its author; clearing it deletes the row. Only
-- the Worker reads or writes it, and who may do what is server/src/data/groupNotes.ts.
create table pnm_group_notes (
  group_id   uuid not null references pnm_groups(id) on delete cascade,
  author_id  uuid not null references users(id) on delete restrict,
  notes      text not null check (notes <> ''),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (group_id, author_id)
);

create index pnm_group_notes_author_idx on pnm_group_notes (author_id);

create trigger pnm_group_notes_updated_at before update on pnm_group_notes
  for each row execute function set_updated_at();

revoke all on table pnm_group_notes from public, anon, authenticated;
alter table pnm_group_notes enable row level security;

comment on table pnm_group_notes is
  'One grader''s note on a whole showcase group. Written only by the Worker.';

-- Round-day attendance. A row means an applicant arrived for the in-person
-- round (Coffee Chat or Group Showcase); presence is the signal, so undoing a
-- check-in deletes the row. One record per applicant per round.
create table round_attendance (
  id             uuid primary key default gen_random_uuid(),
  cycle_id       uuid not null references cycles(id) on delete cascade,
  application_id uuid not null references applications(id) on delete cascade,
  stage          stage not null check (stage in ('coffee_chat', 'group_showcase')),
  checked_in_at  timestamptz not null default now(),
  -- Kept even if that admin is later removed, so the timestamp keeps its meaning.
  checked_in_by  uuid references users(id) on delete set null,
  updated_at     timestamptz not null default now(),
  unique (application_id, stage)
);

create index round_attendance_by_cycle_stage_idx on round_attendance (cycle_id, stage);

create trigger round_attendance_updated_at before update on round_attendance
  for each row execute function set_updated_at();

-- Staff signed up to take part in a round (#183). A row means signed up;
-- withdrawing deletes it. The application round's list is the pairwise
-- generator's default reviewer set. Only the Worker reads or writes it, and who
-- may change what until when is server/src/data/roundSignups.ts.
create table round_participants (
  cycle_id   uuid not null references cycles(id) on delete cascade,
  user_id    uuid not null references users(id) on delete cascade,
  stage      stage not null check (stage <> 'decision'),
  created_at timestamptz not null default now(),
  primary key (cycle_id, user_id, stage)
);

create index round_participants_user_idx on round_participants (user_id);

revoke all on table round_participants from public, anon, authenticated;
alter table round_participants enable row level security;

comment on table round_participants is
  'Staff signed up for a round of a cycle (#183). Row = signed up. Written only by the Worker.';

-- Times an applicant can book a Final Round interview, and who booked them.
-- `capacity` is how many interviews run at once in that slot. Only the Worker
-- reads or writes these; the rules are in set_interview_booking_for_actor and
-- server/src/data/interviews.ts.
create table interview_slots (
  id         uuid primary key default gen_random_uuid(),
  cycle_id   uuid not null references cycles(id) on delete cascade,
  starts_at  timestamptz not null,
  minutes    smallint not null check (minutes between 5 and 240),
  location   text not null default '',
  capacity   smallint not null default 1 check (capacity between 1 and 50),
  created_at timestamptz not null default now(),
  unique (cycle_id, starts_at, location)
);

-- One interview per applicant. A booked slot can't be deleted.
create table interview_bookings (
  application_id uuid primary key references applications(id) on delete cascade,
  slot_id        uuid not null references interview_slots(id),
  created_at     timestamptz not null default now()
);

create index interview_bookings_slot_idx on interview_bookings (slot_id);

revoke all on table interview_slots, interview_bookings from public, anon, authenticated;
alter table interview_slots enable row level security;
alter table interview_bookings enable row level security;

-- Times a coffee chat or showcase runs, and who picked them. Any number of people
-- can pick one: `capacity` is no longer used, and is kept only so the Worker being
-- replaced still works mid-deploy. Drop it once nothing reads it. Only the Worker
-- reads or writes these; the rules are in set_session_signup_for_actor and
-- server/src/data/sessions.ts.
create table round_sessions (
  id         uuid primary key default gen_random_uuid(),
  cycle_id   uuid not null references cycles(id) on delete cascade,
  stage      stage not null check (stage in ('coffee_chat', 'group_showcase')),
  is_makeup  boolean not null default false,
  starts_at  timestamptz not null,
  minutes    smallint not null check (minutes between 5 and 480),
  location   text not null default '',
  capacity   smallint check (capacity between 1 and 500),
  created_at timestamptz not null default now(),
  constraint round_sessions_makeup_ck check (not is_makeup or stage = 'coffee_chat'),
  unique (cycle_id, stage, starts_at, location),
  unique (id, stage)
);

-- One session per applicant per round, regular or make-up. A session someone has
-- picked can't be deleted.
create table session_signups (
  application_id uuid not null references applications(id) on delete cascade,
  stage          stage not null,
  session_id     uuid not null,
  created_at     timestamptz not null default now(),
  primary key (application_id, stage),
  foreign key (session_id, stage) references round_sessions(id, stage)
);

create index session_signups_session_idx on session_signups (session_id);

revoke all on table round_sessions, session_signups from public, anon, authenticated;
alter table round_sessions enable row level security;
alter table session_signups enable row level security;

alter table pnm_groups add constraint pnm_groups_session_fkey
  foreign key (session_id, stage) references round_sessions(id, stage);
create index pnm_groups_session_idx on pnm_groups (session_id);

-- Staff interviewing a booked applicant. Goes with the booking, so cancelling an
-- interview frees its interviewers. Written only through set_interviewer.
create table interview_interviewers (
  application_id uuid not null references interview_bookings(application_id) on delete cascade,
  user_id        uuid not null references users(id) on delete cascade,
  created_at     timestamptz not null default now(),
  primary key (application_id, user_id)
);

create index interview_interviewers_user_idx on interview_interviewers (user_id);

revoke all on table interview_interviewers from public, anon, authenticated;
alter table interview_interviewers enable row level security;

create or replace function check_group_capacity() returns trigger
language plpgsql as $$
declare
  cap smallint;
  n   integer;
begin
  -- An update that does not change the group cannot overfill it, and counting
  -- would include the row being updated.
  if tg_op = 'UPDATE' and new.group_id = old.group_id then
    return new;
  end if;

  select capacity into cap from pnm_groups where id = new.group_id;
  select count(*) into n from pnm_group_members where group_id = new.group_id;
  if n >= cap then
    raise exception 'group % is full (capacity %)', new.group_id, cap;
  end if;
  return new;
end;
$$;

-- Fires on UPDATE too: moving an applicant rewrites group_id, and an
-- INSERT-only trigger would let that overfill the destination.
create trigger pnm_group_members_capacity before insert or update on pnm_group_members
  for each row execute function check_group_capacity();

-- The coffee chat form: PNMs are required to pick TBG members. Stored as ranked
-- preferences so the assigner can honor them; `rank` is 1-based.
--

-- Draws p_groups groups, or about one per five people when it is null. The count is
-- split between Freshman and Sophomore+ by headcount, so every group is one pool,
-- and each pool's people are spread evenly over its groups. A count that would make
-- a group bigger than 12, or smaller than 2, is brought into range.
--
-- Draws only people who are not in a group yet, so an admin can make some groups
-- by hand and generate the rest.
create or replace function draw_groups_core(
  p_cycle uuid,
  p_stage stage,
  p_session uuid,
  p_groups integer
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_session round_sessions%rowtype;
  v_prefix text;
  v_label_n integer;
  v_people uuid[];
  v_fresh integer;
  v_soph integer;
  v_mixed boolean;
  v_fresh_min integer;
  v_fresh_max integer;
  v_soph_min integer;
  v_soph_max integer;
  v_groups integer;
  v_fresh_groups integer;
  v_pool text;
  v_pool_groups integer;
  v_ids uuid[];
  v_take integer;
  v_from integer;
  v_group uuid;
begin
  select * into v_session from round_sessions where id = p_session;

  v_prefix := case
    when v_session.is_makeup then 'Coffee Chat Make-up '
    when p_stage = 'coffee_chat' then 'Coffee Chat Group '
    else 'Group Showcase Group '
  end;

  -- Number on from the groups already there.
  select coalesce(max(substring(label from '\d+$')::integer), 0) into v_label_n
  from pnm_groups
  where cycle_id = p_cycle and stage = p_stage and label like v_prefix || '%';

  -- Everyone in the round, or in the session, with no group yet.
  select coalesce(array_agg(a.id), '{}'),
         count(*) filter (where a.pool = 'freshman'),
         count(*) filter (where a.pool = 'sophomore_plus')
    into v_people, v_fresh, v_soph
  from applications a
  where a.cycle_id = p_cycle
    and a.stage = p_stage
    and a.status not in ('withdrawn', 'rejected')
    and (p_session is null or exists (
      select 1 from session_signups g where g.application_id = a.id and g.session_id = p_session
    ))
    and not exists (
      select 1 from pnm_group_members m where m.application_id = a.id and m.stage = p_stage
    );

  if v_fresh + v_soph = 0 then
    if exists (
      select 1 from pnm_groups
      where cycle_id = p_cycle and stage = p_stage and (p_session is null or session_id = p_session)
    ) then
      raise exception 'everyone in this % is already in a group',
        case when p_session is null then 'round' else 'session' end using errcode = 'P0001';
    end if;
    return jsonb_build_object('groups_created', 0, 'applicants_assigned', 0);
  end if;

  -- Mirrored by planGroups in the client, which previews the split. The pools
  -- stay apart unless one is too small for a group of its own.
  v_mixed := least(v_fresh, v_soph) between 1 and 2;
  if v_mixed then
    v_groups := coalesce(p_groups, round((v_fresh + v_soph) / 5.0)::integer);
    v_groups := least(greatest(v_groups, ceil((v_fresh + v_soph) / 12.0)::integer), (v_fresh + v_soph) / 2);
  else
    v_fresh_min := ceil(v_fresh / 12.0);
    v_fresh_max := greatest(v_fresh_min, v_fresh / 2);
    v_soph_min := ceil(v_soph / 12.0);
    v_soph_max := greatest(v_soph_min, v_soph / 2);
    v_groups := coalesce(p_groups,
      case when v_fresh > 0 then greatest(1, round(v_fresh / 5.0)::integer) else 0 end
      + case when v_soph > 0 then greatest(1, round(v_soph / 5.0)::integer) else 0 end);
    v_groups := least(greatest(v_groups, v_fresh_min + v_soph_min), v_fresh_max + v_soph_max);
    v_fresh_groups := round(v_groups::numeric * v_fresh / (v_fresh + v_soph));
    v_fresh_groups := least(
      greatest(v_fresh_groups, v_fresh_min, v_groups - v_soph_max),
      v_fresh_max,
      v_groups - v_soph_min
    );
  end if;

  foreach v_pool in array case when v_mixed then array['mixed'] else array['freshman', 'sophomore_plus'] end loop
    v_pool_groups := case v_pool
      when 'mixed' then v_groups
      when 'freshman' then v_fresh_groups
      else v_groups - v_fresh_groups
    end;

    -- In a mixed draw the smaller pool goes first, so its people land together.
    select coalesce(array_agg(id order by
             (v_mixed and (pool = 'freshman') = (v_fresh <= v_soph)) desc, random()), '{}')
      into v_ids
    from applications
    where id = any(v_people) and (v_mixed or pool::text = v_pool);

    v_from := 1;
    for i in 1..v_pool_groups loop
      v_take := cardinality(v_ids) / v_pool_groups
        + case when i <= cardinality(v_ids) % v_pool_groups then 1 else 0 end;
      v_label_n := v_label_n + 1;

      insert into pnm_groups (cycle_id, stage, label, pool, capacity, session_id, scheduled_at, is_makeup)
      values (p_cycle, p_stage, v_prefix || v_label_n, v_pool::group_pool, greatest(5, v_take),
              v_session.id, v_session.starts_at, coalesce(v_session.is_makeup, false))
      returning id into v_group;

      insert into pnm_group_members (group_id, stage, application_id)
      select v_group, p_stage, unnest(v_ids[v_from:v_from + v_take - 1]);
      perform sync_pnm_group_pool(v_group);

      v_from := v_from + v_take;
    end loop;
  end loop;

  return jsonb_build_object('groups_created', v_groups, 'applicants_assigned', v_fresh + v_soph);
end;
$$;

create or replace function draw_pnm_groups(
  p_cycle uuid,
  p_stage stage,
  p_groups integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_phase round_phase;
begin
  -- The lock keeps a group being made by hand from taking the same label.
  select current_phase into v_phase from cycles where id = p_cycle for update;

  if v_phase is distinct from 'setup' then
    raise exception 'groups can only be generated during the setup phase' using errcode = 'P0001';
  end if;

  if p_stage not in ('coffee_chat', 'group_showcase') then
    raise exception 'PNM groups can only be generated for coffee_chat or group_showcase';
  end if;

  if exists (select 1 from round_sessions where cycle_id = p_cycle and stage = p_stage) then
    raise exception 'This round runs in sessions. Draw each session''s groups.' using errcode = 'P0001';
  end if;

  return draw_groups_core(p_cycle, p_stage, null, p_groups);
end;
$$;

-- Draw one session's groups from the people signed up for it who have none yet.
-- p_redraw starts the session over first, unless someone in it has checked in.
-- Runs in grading too: a later session is drawn after an earlier one has met.
create or replace function draw_session_groups(
  p_session uuid,
  p_groups integer default null,
  p_redraw boolean default false,
  p_delete_notes boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session round_sessions%rowtype;
  v_phase   round_phase;
  v_notes   integer;
begin
  -- The first lock holds off anyone signing up; the second, another draw or a
  -- group being made by hand from taking the same label.
  select * into v_session from round_sessions where id = p_session for update;
  if not found then
    raise exception 'That session no longer exists.' using errcode = 'P0001';
  end if;
  select current_phase into v_phase from cycles where id = v_session.cycle_id for update;
  if v_phase not in ('setup', 'grading') then
    raise exception 'groups can only be drawn during the setup or grading phases' using errcode = 'P0001';
  end if;

  if p_redraw then
    if exists (
      select 1 from round_attendance ra
        join pnm_group_members m on m.application_id = ra.application_id and m.stage = ra.stage
        join pnm_groups g on g.id = m.group_id
       where g.session_id = p_session
    ) then
      raise exception 'Someone in this session has checked in, so its groups can''t be redrawn. Move people instead.'
        using errcode = 'P0001';
    end if;

    -- The same warning as reset_pnm_groups: group notes go with their groups.
    perform 1 from pnm_groups where session_id = p_session order by id for update;
    select count(*) into v_notes
      from pnm_group_notes n join pnm_groups g on g.id = n.group_id where g.session_id = p_session;
    if v_notes > 0 and not p_delete_notes then
      raise exception 'These groups have % group note%, which would be deleted with them.',
        v_notes, case when v_notes = 1 then '' else 's' end using errcode = 'PT409';
    end if;

    delete from review_assignments ra
     using pnm_group_members m, pnm_groups g
     where g.session_id = p_session and m.group_id = g.id
       and ra.application_id = m.application_id and ra.stage = g.stage;
    delete from pnm_groups where session_id = p_session;
  end if;

  return draw_groups_core(v_session.cycle_id, v_session.stage, p_session, p_groups);
end;
$$;

-- The draw by group size that draw_pnm_groups replaced. Kept only so the Worker
-- being replaced still works mid-deploy; drop it once nothing calls it.
create or replace function generate_pnm_groups(
  p_cycle uuid,
  p_stage stage,
  p_size integer default 5
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  freshman_ids uuid[] := '{}';
  sophomore_ids uuid[] := '{}';
  batch uuid[];
  group_id uuid;
  group_n integer := 0;
  created_n integer := 0;
  assigned_n integer := 0;
  label_prefix text;
  
  n_fresh integer;
  g_fresh integer;
  base_fresh integer;
  extra_fresh integer;
  take_fresh integer;
  i integer;

  n_soph integer;
  g_soph integer;
  base_soph integer;
  extra_soph integer;
  take_soph integer;
  v_phase round_phase;
begin

  -- The lock keeps a group being made by hand from taking the same label.
  select current_phase into v_phase from cycles where id = p_cycle for update;

  if v_phase is distinct from 'setup' then
    raise exception 'groups can only be generated during the setup phase' using errcode = 'P0001';
  end if;

  if p_stage not in ('coffee_chat', 'group_showcase') then
    raise exception 'PNM groups can only be generated for coffee_chat or group_showcase';
  end if;

  if p_size < 2 or p_size > 12 then
    raise exception 'group size must be between 2 and 12, got %', p_size;
  end if;

  label_prefix := case
    when p_stage = 'coffee_chat' then 'Coffee Chat Group '
    else 'Group Showcase Group '
  end;

  -- Number on from the groups already there.
  select coalesce(max(substring(label from '\d+$')::integer), 0) into group_n
  from pnm_groups
  where cycle_id = p_cycle and stage = p_stage and label like label_prefix || '%';

  select coalesce(array_agg(id order by random()), '{}')
    into freshman_ids
  from applications
  where cycle_id = p_cycle
    and stage = p_stage
    and status not in ('withdrawn', 'rejected')
    and pool = 'freshman'
    and not exists (
      select 1 from pnm_group_members m where m.application_id = applications.id and m.stage = p_stage
    );

  select coalesce(array_agg(id order by random()), '{}')
    into sophomore_ids
  from applications
  where cycle_id = p_cycle
    and stage = p_stage
    and status not in ('withdrawn', 'rejected')
    and pool = 'sophomore_plus'
    and not exists (
      select 1 from pnm_group_members m where m.application_id = applications.id and m.stage = p_stage
    );

  if cardinality(freshman_ids) + cardinality(sophomore_ids) = 0
     and exists (select 1 from pnm_groups where cycle_id = p_cycle and stage = p_stage) then
    raise exception 'everyone in this round is already in a group' using errcode = 'P0001';
  end if;

  -- 1. Balanced partitioning for pure Freshman groups
  n_fresh := coalesce(array_length(freshman_ids, 1), 0);
  if n_fresh > 0 then
    g_fresh := greatest(1, round(n_fresh::numeric / p_size::numeric)::integer);
    base_fresh := n_fresh / g_fresh;
    extra_fresh := n_fresh % g_fresh;

    for i in 1..g_fresh loop
      take_fresh := case when i <= extra_fresh then base_fresh + 1 else base_fresh end;
      batch := freshman_ids[1:take_fresh];
      freshman_ids := freshman_ids[take_fresh + 1:coalesce(array_length(freshman_ids, 1), 0)];
      group_n := group_n + 1;

      insert into pnm_groups (cycle_id, stage, label, pool, capacity)
      values (p_cycle, p_stage, label_prefix || group_n, 'freshman', greatest(p_size, take_fresh))
      returning id into group_id;

      insert into pnm_group_members (group_id, stage, application_id)
      select group_id, p_stage, unnest(batch);

      created_n := created_n + 1;
      assigned_n := assigned_n + coalesce(array_length(batch, 1), 0);
    end loop;
  end if;

  -- 2. Balanced partitioning for pure Sophomore+ groups
  n_soph := coalesce(array_length(sophomore_ids, 1), 0);
  if n_soph > 0 then
    g_soph := greatest(1, round(n_soph::numeric / p_size::numeric)::integer);
    base_soph := n_soph / g_soph;
    extra_soph := n_soph % g_soph;

    for i in 1..g_soph loop
      take_soph := case when i <= extra_soph then base_soph + 1 else base_soph end;
      batch := sophomore_ids[1:take_soph];
      sophomore_ids := sophomore_ids[take_soph + 1:coalesce(array_length(sophomore_ids, 1), 0)];
      group_n := group_n + 1;

      insert into pnm_groups (cycle_id, stage, label, pool, capacity)
      values (p_cycle, p_stage, label_prefix || group_n, 'sophomore_plus', greatest(p_size, take_soph))
      returning id into group_id;

      insert into pnm_group_members (group_id, stage, application_id)
      select group_id, p_stage, unnest(batch);

      created_n := created_n + 1;
      assigned_n := assigned_n + coalesce(array_length(batch, 1), 0);
    end loop;
  end if;

  return jsonb_build_object(
    'groups_created', created_n,
    'applicants_assigned', assigned_n
  );
end;
$$;

-- Claiming a group: the member becomes one of its hosts for the round and gets a
-- review assignment for each applicant in it. The logic lives in
-- claim_pnm_group_core, which takes the member explicitly and no client role may
-- call. Its entry point is claim_pnm_group_for_actor(p_group, p_actor): the
-- Worker, with the service key, after checking the actor is staff.
create or replace function claim_pnm_group_core(p_group uuid, p_member uuid)
returns jsonb
language plpgsql
-- INVOKER, not definer: called through the definer entry points it runs as the
-- table owner; called directly by a client it runs with that client's own
-- rights (RLS today, no table grants after lockdown), so a mis-granted EXECUTE
-- still cannot move applicants or assign hosts.
security invoker
set search_path = public
as $$
declare
  group_stage stage;
  group_cycle uuid;
  group_session uuid;
  v_phase round_phase;
  assigned_n integer;
begin
  -- Hosts are staff. The member used to be the caller, staff by definition; now
  -- it is a parameter, so the data rule is checked here.
  if not exists (
    select 1 from users where id = p_member and role in ('admin', 'member') and is_active
  ) then
    raise exception 'a group host must be an active staff member' using errcode = 'P0001';
  end if;

  select stage, cycle_id, session_id into group_stage, group_cycle, group_session
  from pnm_groups
  where id = p_group;

  if group_stage is null then
    raise exception 'group not found';
  end if;

  select current_phase into v_phase from cycles where id = group_cycle;

  if v_phase not in ('setup', 'grading') then
    raise exception 'groups can only be claimed during the setup or grading phases' using errcode = 'P0001';
  end if;

  -- Move the reviewer's active host presence to the new group for this round, or
  -- for this session where the round has them: they can host at each one.
  delete from pnm_group_hosts
  where member_id = p_member
    and group_id in (
      select id from pnm_groups
      where cycle_id = group_cycle
        and stage = group_stage
        and session_id is not distinct from group_session
    );

  insert into pnm_group_hosts (group_id, member_id)
  values (p_group, p_member)
  on conflict do nothing;

  -- Ensure review assignments exist for this group's applicants
  insert into review_assignments (application_id, reviewer_id, stage)
  select application_id, p_member, group_stage
  from pnm_group_members
  where group_id = p_group
  on conflict do nothing;

  get diagnostics assigned_n = row_count;

  return jsonb_build_object(
    'group_id', p_group,
    'stage', group_stage,
    'assignments_created', assigned_n
  );
end;
$$;

revoke all on function claim_pnm_group_core(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function claim_pnm_group_for_actor(p_group uuid, p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'claim_pnm_group_for_actor is callable only by the service role' using errcode = '42501';
  end if;
  return claim_pnm_group_core(p_group, p_actor);
end;
$$;

revoke all on function claim_pnm_group_for_actor(uuid, uuid) from public, anon, authenticated;
grant execute on function claim_pnm_group_for_actor(uuid, uuid) to service_role;

-- Clear a round's groups so an admin can regenerate from scratch — the way to
-- reshuffle everyone, since draw_pnm_groups leaves existing groups alone.
-- Deleting the groups cascades their members and hosts; the grading claims those
-- hosts created (review_assignments for this stage) are cleared too, so the
-- reshuffle starts clean. Submitted grades live in `reviews` and are left
-- untouched.
create or replace function reset_pnm_groups(p_cycle uuid, p_stage stage, p_delete_notes boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  removed_n integer := 0;
  v_notes   integer;
begin

  if p_stage not in ('coffee_chat', 'group_showcase') then
    raise exception 'PNM groups only exist for coffee_chat or group_showcase';
  end if;

  if exists (select 1 from round_sessions where cycle_id = p_cycle and stage = p_stage) then
    raise exception 'This round runs in sessions. Redraw one session''s groups at a time.' using errcode = 'P0001';
  end if;

  -- Group notes go with their groups, so the admin has to say so. The lock holds
  -- off a note being written between this check and the delete.
  perform 1 from pnm_groups where cycle_id = p_cycle and stage = p_stage order by id for update;
  select count(*) into v_notes
    from pnm_group_notes n join pnm_groups g on g.id = n.group_id
   where g.cycle_id = p_cycle and g.stage = p_stage;
  if v_notes > 0 and not p_delete_notes then
    raise exception 'These groups have % group note%, which would be deleted with them.',
      v_notes, case when v_notes = 1 then '' else 's' end using errcode = 'PT409';
  end if;

  delete from review_assignments ra
  using applications a
  where ra.application_id = a.id
    and a.cycle_id = p_cycle
    and ra.stage = p_stage;

  with deleted as (
    delete from pnm_groups
    where cycle_id = p_cycle and stage = p_stage
    returning 1
  )
  select count(*) into removed_n from deleted;

  return jsonb_build_object('groups_removed', removed_n);
end;
$$;

grant execute on function generate_pnm_groups(uuid, stage, integer) to service_role;
revoke all on function draw_pnm_groups(uuid, stage, integer) from public, anon, authenticated;
revoke all on function draw_groups_core(uuid, stage, uuid, integer) from public, anon, authenticated;
revoke all on function draw_session_groups(uuid, integer, boolean, boolean) from public, anon, authenticated;
grant execute on function draw_session_groups(uuid, integer, boolean, boolean) to service_role;
grant execute on function draw_pnm_groups(uuid, stage, integer) to service_role;
grant execute on function reset_pnm_groups(uuid, stage, boolean) to service_role;

-- Derive a group's pool from the applicants actually in it. Groups are drawn
-- pure (all freshman or all sophomore_plus), so a cross-pool move has to be
-- reflected in the badge rather than left lying. Called for BOTH sides of a
-- move, so a group that becomes pure again drops back out of 'mixed'. An empty
-- group keeps the pool it was drawn as; there is nothing to derive from.
create or replace function sync_pnm_group_pool(p_group uuid)
returns group_pool
language plpgsql
security definer
set search_path = public
as $$
declare
  v_distinct integer;
  v_pool     group_pool;
begin
  select count(distinct a.pool)
    into v_distinct
  from pnm_group_members m
  join applications a on a.id = m.application_id
  where m.group_id = p_group;

  if v_distinct = 0 then
    select pool into v_pool from pnm_groups where id = p_group;
    return v_pool;
  elsif v_distinct = 1 then
    select a.pool::text::group_pool
      into v_pool
    from pnm_group_members m
    join applications a on a.id = m.application_id
    where m.group_id = p_group
    limit 1;
  else
    v_pool := 'mixed';
  end if;

  update pnm_groups set pool = v_pool where id = p_group;
  return v_pool;
end;
$$;

-- Hand one applicant's grading assignments from one group's hosts to another's.
-- Either side may be null: a null p_from_group is a placement (nothing to
-- clear) and a null p_to_group is a removal (nothing to create), which is why
-- move, remove, swap and the bulk clear can all share it.
--
-- Two guards, both load-bearing: a host of BOTH groups keeps their assignment
-- rather than losing and regaining it, and a host who already submitted a
-- review keeps theirs always -- dropping it would strand a real grade.
create or replace function reconcile_pnm_group_assignments(
  p_application uuid,
  p_from_group  uuid,
  p_to_group    uuid,
  p_stage       stage,
  out removed   integer,
  out created   integer
)
language plpgsql
security invoker
set search_path = public
as $$
begin
  removed := 0;
  created := 0;

  -- pnm_group_hosts.member_id is NOT NULL, so the NOT IN is safe; with a null
  -- p_to_group the subquery is empty and every old host's assignment goes.
  if p_from_group is not null then
    with gone as (
      delete from review_assignments ra
      where ra.application_id = p_application
        and ra.stage = p_stage
        and ra.reviewer_id in (
          select member_id from pnm_group_hosts where group_id = p_from_group
        )
        and ra.reviewer_id not in (
          select member_id from pnm_group_hosts where group_id = p_to_group
        )
        and not exists (
          select 1 from reviews r
          where r.application_id = ra.application_id
            and r.reviewer_id = ra.reviewer_id
            and r.stage = ra.stage
            and r.submitted_at is not null
        )
      returning 1
    )
    select count(*) into removed from gone;
  end if;

  if p_to_group is not null then
    with made as (
      insert into review_assignments (application_id, reviewer_id, stage)
      select p_application, h.member_id, p_stage
      from pnm_group_hosts h
      where h.group_id = p_to_group
      on conflict do nothing
      returning 1
    )
    select count(*) into created from made;
  end if;
end;
$$;

revoke all on function reconcile_pnm_group_assignments(uuid, uuid, uuid, stage)
  from public, anon, authenticated, service_role;

-- Move one applicant into another group for the round, admin only. The
-- surgical alternative to reset+regenerate, which wipes every group, host
-- claim, and review assignment for the stage.
--
-- Grading claims follow the applicant: hosts of the old group lose their
-- assignment, hosts of the new group gain one. A host who ALREADY SUBMITTED a
-- grade keeps theirs, since dropping it would strand a real review. The
-- applicant may currently have no group at all, which makes this the "place an
-- ungrouped applicant" path too (candidates who advanced after the draw).
-- Logic in move_pnm_group_member_core, which takes the actor recorded in
-- application_events explicitly and no client role may call. Its entry point is
-- move_pnm_group_member_for_actor: the Worker, service key, after checking the
-- actor is an admin.
create or replace function move_pnm_group_member_core(p_application uuid, p_to_group uuid, p_actor uuid)
returns jsonb
language plpgsql
-- INVOKER, not definer: called through the definer entry points it runs as the
-- table owner; called directly by a client it runs with that client's own
-- rights (RLS today, no table grants after lockdown), so a mis-granted EXECUTE
-- still cannot move applicants or assign hosts.
security invoker
set search_path = public
as $$
declare
  v_to        pnm_groups%rowtype;
  v_from      uuid;
  v_from_label text;
  v_phase     round_phase;
  v_app_cycle uuid;
  v_app_stage stage;
  v_app_status application_status;
  v_filled    integer;
  -- As large as a group can get.
  v_max       constant integer := 12;
  v_removed   integer := 0;
  v_created   integer := 0;
  v_to_pool   group_pool;
begin
  select * into v_to from pnm_groups where id = p_to_group;
  if v_to.id is null then
    raise exception 'target group not found';
  end if;

  -- Same window as claiming a group: setup (before the round) and grading
  -- (during it, which is exactly when someone turns up in the wrong room).
  select current_phase into v_phase from cycles where id = v_to.cycle_id;
  if v_phase not in ('setup', 'grading') then
    raise exception 'applicants can only be moved during the setup or grading phases'
      using errcode = 'P0001';
  end if;

  select cycle_id, stage, status
    into v_app_cycle, v_app_stage, v_app_status
  from applications
  where id = p_application
  for no key update;

  if v_app_cycle is null then
    raise exception 'applicant not found';
  end if;
  if v_app_cycle <> v_to.cycle_id then
    raise exception 'applicant belongs to a different cycle';
  end if;
  if v_app_stage <> v_to.stage then
    raise exception 'applicant is not in the % round', v_to.stage
      using errcode = 'P0001';
  end if;
  if v_app_status = 'withdrawn' then
    raise exception 'withdrawn applicants cannot be grouped' using errcode = 'P0001';
  end if;

  select m.group_id, g.label
    into v_from, v_from_label
  from pnm_group_members m
  join pnm_groups g on g.id = m.group_id
  where m.application_id = p_application and m.stage = v_to.stage;

  if v_from = p_to_group then
    return jsonb_build_object(
      'moved', false,
      'from_group_id', v_from,
      'to_group_id', p_to_group,
      'to_group_pool', v_to.pool,
      'assignments_removed', 0,
      'assignments_created', 0
    );
  end if;

  -- Both groups, always in the same order, so two moves at once can neither
  -- overfill one nor deadlock.
  perform 1 from pnm_groups where id in (p_to_group, v_from) order by id for no key update;
  select capacity into v_to.capacity from pnm_groups where id = p_to_group;

  -- The drawn size is a target, not a limit: an admin placing someone in a full
  -- group makes room for them, up to v_max.
  select count(*) into v_filled from pnm_group_members where group_id = p_to_group;
  if v_filled >= greatest(v_to.capacity, v_max) then
    raise exception '% is full (% applicants)', v_to.label, v_filled using errcode = 'P0001';
  elsif v_filled >= v_to.capacity then
    update pnm_groups set capacity = v_filled + 1 where id = p_to_group;
  end if;

  if v_from is not null then
    delete from pnm_group_members
    where application_id = p_application and stage = v_to.stage;
  end if;

  insert into pnm_group_members (group_id, stage, application_id)
  values (p_to_group, v_to.stage, p_application);

  select removed, created
    into v_removed, v_created
  from reconcile_pnm_group_assignments(p_application, v_from, p_to_group, v_to.stage);

  v_to_pool := sync_pnm_group_pool(p_to_group);
  if v_from is not null then
    perform sync_pnm_group_pool(v_from);
  end if;

  insert into application_events (application_id, actor_id, note)
  values (
    p_application,
    p_actor,
    case
      when v_from is null then format('Placed in %s (%s)', v_to.label, v_to.stage)
      else format('Moved from %s to %s (%s)', v_from_label, v_to.label, v_to.stage)
    end
  );

  return jsonb_build_object(
    'moved', true,
    'from_group_id', v_from,
    'to_group_id', p_to_group,
    'to_group_pool', v_to_pool,
    'assignments_removed', v_removed,
    'assignments_created', v_created
  );
end;
$$;

revoke all on function move_pnm_group_member_core(uuid, uuid, uuid) from public, anon, authenticated, service_role;

create or replace function move_pnm_group_member_for_actor(p_application uuid, p_to_group uuid, p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'move_pnm_group_member_for_actor is callable only by the service role' using errcode = '42501';
  end if;
  return move_pnm_group_member_core(p_application, p_to_group, p_actor);
end;
$$;

revoke all on function move_pnm_group_member_for_actor(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function move_pnm_group_member_for_actor(uuid, uuid, uuid) to service_role;

-- sync_pnm_group_pool is an internal helper of the move; callers go through it.
revoke execute on function sync_pnm_group_pool(uuid) from public, anon, authenticated;

-- Take one applicant out of their group for the round. They keep their place in
-- the round itself -- the Groups page lists anyone in no group -- so if they
-- turn up late, re-seating them is an ordinary Move.
create or replace function remove_pnm_group_member_core(p_application uuid, p_stage stage, p_actor uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_from       uuid;
  v_from_label text;
  v_cycle      uuid;
  v_phase      round_phase;
  v_removed    integer := 0;
begin
  select m.group_id, g.label, g.cycle_id
    into v_from, v_from_label, v_cycle
  from pnm_group_members m
  join pnm_groups g on g.id = m.group_id and g.stage = m.stage
  where m.application_id = p_application and m.stage = p_stage;

  -- Already out: idempotent, so a double-tap is not an error.
  if v_from is null then
    return jsonb_build_object('removed', false, 'from_group_id', null, 'assignments_removed', 0);
  end if;

  select current_phase into v_phase from cycles where id = v_cycle;
  if v_phase not in ('setup', 'grading') then
    raise exception 'applicants can only be moved during the setup or grading phases'
      using errcode = 'P0001';
  end if;

  delete from pnm_group_members
  where application_id = p_application and stage = p_stage;

  select removed
    into v_removed
  from reconcile_pnm_group_assignments(p_application, v_from, null, p_stage);

  perform sync_pnm_group_pool(v_from);

  insert into application_events (application_id, actor_id, note)
  values (p_application, p_actor,
          format('Removed from %s (%s) - not checked in', v_from_label, p_stage));

  return jsonb_build_object(
    'removed', true,
    'from_group_id', v_from,
    'assignments_removed', v_removed
  );
end;
$$;

revoke all on function remove_pnm_group_member_core(uuid, stage, uuid)
  from public, anon, authenticated, service_role;

create or replace function remove_pnm_group_member_for_actor(p_application uuid, p_stage stage, p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'remove_pnm_group_member_for_actor is callable only by the service role' using errcode = '42501';
  end if;
  return remove_pnm_group_member_core(p_application, p_stage, p_actor);
end;
$$;

revoke all on function remove_pnm_group_member_for_actor(uuid, stage, uuid) from public, anon, authenticated;
grant execute on function remove_pnm_group_member_for_actor(uuid, stage, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Bulk clear: every no-show out of this round's groups
-- ---------------------------------------------------------------------------

-- One call, loop inside the database. Refuses while nobody at all has been
-- checked in: run before the door opens it would empty every group, which reads
-- as a bug and costs a full regenerate to undo.
create or replace function clear_not_checked_in_pnm_members_core(p_cycle uuid, p_stage stage, p_actor uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_phase   round_phase;
  r         record;
  v_removed integer := 0;
  v_assign  integer := 0;
  v_one     integer;
  v_groups  uuid[] := '{}';
  v_ids     uuid[] := '{}';
begin
  if p_stage not in ('coffee_chat', 'group_showcase') then
    raise exception 'PNM groups only exist for coffee_chat or group_showcase'
      using errcode = 'P0001';
  end if;

  select current_phase into v_phase from cycles where id = p_cycle;
  if v_phase not in ('setup', 'grading') then
    raise exception 'applicants can only be moved during the setup or grading phases'
      using errcode = 'P0001';
  end if;

  if not exists (select 1 from round_attendance where cycle_id = p_cycle and stage = p_stage) then
    raise exception 'no one has been checked in for this round yet' using errcode = 'P0001';
  end if;

  -- FOR UPDATE OF m so a concurrent move cannot reseat someone mid-sweep.
  for r in
    select m.application_id, m.group_id, g.label
      from pnm_group_members m
      join pnm_groups g on g.id = m.group_id and g.stage = m.stage
     where g.cycle_id = p_cycle
       and g.stage = p_stage
       and not exists (
         select 1 from round_attendance ra
          where ra.application_id = m.application_id
            and ra.stage = p_stage
       )
       -- A make-up group that hasn't met yet has no no-shows: its people are
       -- waiting for it (#175). Attendance is per round, not per group, so only a
       -- check-in from an hour before its time onwards counts as the make-up
       -- meeting. With no time set there is no telling, so it is left alone.
       -- A session's groups wait for the session to start and someone in it to
       -- check in: until then "not checked in" only means "not due yet". A group
       -- with no session, in a round that has them, waits for someone in it.
       and (g.session_id is not null or g.is_makeup or not exists (
         select 1 from pnm_groups sg
          where sg.cycle_id = p_cycle and sg.stage = p_stage and sg.session_id is not null and not sg.is_makeup
       ) or exists (
         select 1 from pnm_group_members gm
           join round_attendance ra on ra.application_id = gm.application_id and ra.stage = gm.stage
          where gm.group_id = g.id
       ))
       and (g.session_id is null or (g.scheduled_at <= now() and exists (
         select 1 from pnm_groups sg
           join pnm_group_members sm on sm.group_id = sg.id
           join round_attendance ra on ra.application_id = sm.application_id and ra.stage = sm.stage
          where sg.session_id = g.session_id
       )))
       and (not g.is_makeup or g.session_id is not null or exists (
         select 1 from pnm_group_members gm
           join round_attendance ra
             on ra.application_id = gm.application_id and ra.stage = gm.stage
          where gm.group_id = g.id
            and ra.checked_in_at >= g.scheduled_at - interval '1 hour'
       ))
     order by g.label, m.application_id
       for update of m
  loop
    delete from pnm_group_members
    where application_id = r.application_id and stage = p_stage;

    select removed
      into v_one
    from reconcile_pnm_group_assignments(r.application_id, r.group_id, null, p_stage);
    v_assign := v_assign + v_one;

    insert into application_events (application_id, actor_id, note)
    values (r.application_id, p_actor,
            format('Removed from %s (%s) - not checked in', r.label, p_stage));

    v_removed := v_removed + 1;
    v_ids := v_ids || r.application_id;
    if not (r.group_id = any(v_groups)) then
      v_groups := v_groups || r.group_id;
    end if;
  end loop;

  -- Once per affected group, after every removal: a group emptied of one pool
  -- drops back out of 'mixed'.
  perform sync_pnm_group_pool(g) from unnest(v_groups) as g;

  return jsonb_build_object(
    'removed', v_removed,
    'assignments_removed', v_assign,
    'application_ids', to_jsonb(v_ids)
  );
end;
$$;

revoke all on function clear_not_checked_in_pnm_members_core(uuid, stage, uuid)
  from public, anon, authenticated, service_role;

create or replace function clear_not_checked_in_pnm_members_for_actor(p_cycle uuid, p_stage stage, p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'clear_not_checked_in_pnm_members_for_actor is callable only by the service role' using errcode = '42501';
  end if;
  return clear_not_checked_in_pnm_members_core(p_cycle, p_stage, p_actor);
end;
$$;

revoke all on function clear_not_checked_in_pnm_members_for_actor(uuid, stage, uuid) from public, anon, authenticated;
grant execute on function clear_not_checked_in_pnm_members_for_actor(uuid, stage, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Make-up groups (#175)
-- ---------------------------------------------------------------------------

-- Add one group to a round that is already drawn, for people who missed it, and
-- seat them. Seating goes through move_pnm_group_member_core, so capacity, the
-- phase window, host assignments and application_events all behave as for an
-- ordinary move. All or nothing: one ineligible applicant refuses the group.
create or replace function create_makeup_pnm_group_for_actor(
  p_cycle        uuid,
  p_stage        stage,
  p_applications uuid[],
  p_scheduled_at timestamptz,
  p_location     text,
  p_actor        uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_phase  round_phase;
  v_ids    uuid[];
  v_id     uuid;
  v_group  uuid;
  v_prefix text;
  v_label  text;
  v_n      integer := 1;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'create_makeup_pnm_group_for_actor is callable only by the service role' using errcode = '42501';
  end if;

  if p_stage not in ('coffee_chat', 'group_showcase') then
    raise exception 'PNM groups only exist for coffee_chat or group_showcase' using errcode = 'P0001';
  end if;

  -- The lock keeps two admins from picking the same label.
  select current_phase into v_phase from cycles where id = p_cycle for update;
  if v_phase is null or v_phase not in ('setup', 'grading') then
    raise exception 'make-up groups can only be added during the setup or grading phases'
      using errcode = 'P0001';
  end if;

  -- Someone can only have missed a round that has been drawn.
  if not exists (
    select 1 from pnm_groups where cycle_id = p_cycle and stage = p_stage and not is_makeup
  ) then
    raise exception 'generate this round''s groups before adding a make-up group' using errcode = 'P0001';
  end if;

  select array_agg(distinct x) into v_ids from unnest(p_applications) x where x is not null;
  if coalesce(cardinality(v_ids), 0) not between 1 and 12 then
    raise exception 'a make-up group needs between 1 and 12 applicants' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from round_attendance where stage = p_stage and application_id = any(v_ids)
  ) then
    raise exception 'someone selected has already checked in for this round' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from applications where id = any(v_ids) and status = 'rejected'
  ) then
    raise exception 'rejected applicants cannot be put in a make-up group' using errcode = 'P0001';
  end if;

  v_prefix := case when p_stage = 'coffee_chat' then 'Coffee Chat' else 'Group Showcase' end;
  loop
    v_label := format('%s Make-up %s', v_prefix, v_n);
    exit when not exists (
      select 1 from pnm_groups where cycle_id = p_cycle and stage = p_stage and label = v_label
    );
    v_n := v_n + 1;
  end loop;

  -- The pool is a placeholder until the first move derives it. Room for at least
  -- five, so a later no-show can join instead of needing a group of their own.
  insert into pnm_groups (cycle_id, stage, label, pool, capacity, scheduled_at, location, is_makeup)
  values (p_cycle, p_stage, v_label, 'mixed', greatest(5, cardinality(v_ids)),
          p_scheduled_at, nullif(btrim(p_location), ''), true)
  returning id into v_group;

  foreach v_id in array v_ids loop
    -- The move would take someone out of the group they are already in. Checked
    -- on its result, so a seat given a moment ago is caught too.
    if move_pnm_group_member_core(v_id, v_group, p_actor) ->> 'from_group_id' is not null then
      raise exception 'someone selected is already in a group for this round' using errcode = 'P0001';
    end if;
  end loop;

  return jsonb_build_object(
    'group_id', v_group,
    'label', v_label,
    'applicants_assigned', cardinality(v_ids)
  );
end;
$$;

revoke all on function create_makeup_pnm_group_for_actor(uuid, stage, uuid[], timestamptz, text, uuid) from public, anon, authenticated;
grant execute on function create_makeup_pnm_group_for_actor(uuid, stage, uuid[], timestamptz, text, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Groups made by hand, and deleting any group
-- ---------------------------------------------------------------------------

-- Make one group from applicants an admin picked, who must not be in one yet.
-- Seating goes through move_pnm_group_member_core, so the phase window, host
-- assignments and application_events all behave as for an ordinary move. All or
-- nothing: one ineligible applicant refuses the group.
create or replace function create_pnm_group_for_actor(
  p_cycle        uuid,
  p_stage        stage,
  p_applications uuid[],
  p_actor        uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_phase  round_phase;
  v_ids    uuid[];
  v_id     uuid;
  v_group  uuid;
  v_prefix text;
  v_label  text;
  v_session round_sessions%rowtype;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'create_pnm_group_for_actor is callable only by the service role' using errcode = '42501';
  end if;

  if p_stage not in ('coffee_chat', 'group_showcase') then
    raise exception 'PNM groups only exist for coffee_chat or group_showcase' using errcode = 'P0001';
  end if;

  -- The lock keeps two admins, or an admin and the draw, from picking the same label.
  select current_phase into v_phase from cycles where id = p_cycle for update;
  if v_phase is null or v_phase not in ('setup', 'grading') then
    raise exception 'groups can only be added during the setup or grading phases' using errcode = 'P0001';
  end if;

  select array_agg(distinct x) into v_ids from unnest(p_applications) x where x is not null;
  if coalesce(cardinality(v_ids), 0) not between 1 and 12 then
    raise exception 'a group needs between 1 and 12 applicants' using errcode = 'P0001';
  end if;

  if exists (select 1 from applications where id = any(v_ids) and status = 'rejected') then
    raise exception 'rejected applicants cannot be grouped' using errcode = 'P0001';
  end if;

  -- The group meets in the session its people signed up for. Anyone in it who
  -- hadn't picked one joins them.
  if (select count(distinct session_id) from session_signups
       where application_id = any(v_ids) and stage = p_stage) > 1 then
    raise exception 'they signed up for different sessions' using errcode = 'P0001';
  end if;
  select s.* into v_session from round_sessions s
    join session_signups g on g.session_id = s.id
   where g.application_id = any(v_ids) and g.stage = p_stage limit 1;
  if v_session.id is null and exists (
    select 1 from round_sessions where cycle_id = p_cycle and stage = p_stage and not is_makeup
  ) then
    raise exception 'Nobody selected has a session yet. Place one of them on the Sessions page first.' using errcode = 'P0001';
  end if;
  -- A group in a session that is over is for people who came to it.
  if v_session.starts_at + make_interval(mins => v_session.minutes) <= now() and exists (
    select 1 from unnest(v_ids) x where not exists (
      select 1 from round_attendance where application_id = x and stage = p_stage
    )
  ) then
    raise exception 'That session is over. Check in whoever came, and move the rest to a later one on the Sessions page.'
      using errcode = 'P0001';
  end if;

  -- Named and numbered as draw_pnm_groups does, so the two mix.
  v_prefix := case when v_session.is_makeup then 'Coffee Chat Make-up ' when p_stage = 'coffee_chat' then 'Coffee Chat Group ' else 'Group Showcase Group ' end;
  select v_prefix || coalesce(max(substring(label from '\d+$')::integer), 0) + 1 into v_label
  from pnm_groups
  where cycle_id = p_cycle and stage = p_stage and label like v_prefix || '%';

  -- The pool is a placeholder until the first move derives it.
  insert into pnm_groups (cycle_id, stage, label, pool, capacity, session_id, scheduled_at, is_makeup)
  values (p_cycle, p_stage, v_label, 'mixed', greatest(5, cardinality(v_ids)),
          v_session.id, v_session.starts_at, coalesce(v_session.is_makeup, false))
  returning id into v_group;

  foreach v_id in array v_ids loop
    -- The move would take someone out of the group they are already in.
    if move_pnm_group_member_core(v_id, v_group, p_actor) ->> 'from_group_id' is not null then
      raise exception 'someone selected is already in a group for this round' using errcode = 'P0001';
    end if;
  end loop;

  return jsonb_build_object(
    'group_id', v_group,
    'label', v_label,
    'applicants_assigned', cardinality(v_ids)
  );
end;
$$;

revoke all on function create_pnm_group_for_actor(uuid, stage, uuid[], uuid) from public, anon, authenticated;
grant execute on function create_pnm_group_for_actor(uuid, stage, uuid[], uuid) to service_role;

-- Delete a group with nobody active in it. False if there is no such group. The
-- row lock makes a concurrent placement wait, so nobody can be seated between
-- the check and the delete. Withdrawn and rejected members are hidden on the
-- Groups screen, so they don't block it; they are taken out here, with their
-- hosts' unsubmitted assignments.
create or replace function delete_pnm_group_for_actor(p_group uuid, p_actor uuid, p_delete_notes boolean default false)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_label text;
  v_stage stage;
  v_id    uuid;
  v_notes integer;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'delete_pnm_group_for_actor is callable only by the service role' using errcode = '42501';
  end if;

  select label, stage into v_label, v_stage
  from pnm_groups where id = p_group
  for update;
  if not found then
    return false;
  end if;

  if exists (
    select 1 from pnm_group_members m
      join applications a on a.id = m.application_id
     where m.group_id = p_group and a.status not in ('withdrawn', 'rejected')
  ) then
    raise exception 'move everyone out of this group before deleting it' using errcode = 'P0001';
  end if;

  select count(*) into v_notes from pnm_group_notes where group_id = p_group;
  if v_notes > 0 and not p_delete_notes then
    raise exception 'This group has % group note%, which would be deleted with it.',
      v_notes, case when v_notes = 1 then '' else 's' end using errcode = 'PT409';
  end if;

  for v_id in select application_id from pnm_group_members where group_id = p_group loop
    perform reconcile_pnm_group_assignments(v_id, p_group, null, v_stage);
    insert into application_events (application_id, actor_id, note)
    values (v_id, p_actor, format('Removed from %s (%s) - group deleted', v_label, v_stage));
  end loop;

  delete from pnm_groups where id = p_group;
  return true;
end;
$$;

revoke all on function delete_pnm_group_for_actor(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function delete_pnm_group_for_actor(uuid, uuid, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- Swap: two applicants trade groups
-- ---------------------------------------------------------------------------

-- A swap is net-zero on both groups, so it needs no capacity check and a FULL
-- group is a legal destination -- which a move can never offer. Both membership
-- rows are deleted first and then both inserts land, so check_group_capacity()
-- only ever sees each group back at the count it already held legally.
--
-- Strictly group-to-group: with one side ungrouped this is a move, and saying
-- so is more useful than silently doing something else.
create or replace function swap_pnm_group_members_core(
  p_app_a uuid,
  p_app_b uuid,
  p_stage stage,
  p_actor uuid
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_a_group    uuid;
  v_a_label    text;
  v_a_cycle    uuid;
  v_a_stage    stage;
  v_a_status   application_status;
  v_b_group    uuid;
  v_b_label    text;
  v_b_cycle    uuid;
  v_b_stage    stage;
  v_b_status   application_status;
  v_phase      round_phase;
  v_a_removed  integer := 0;
  v_a_created  integer := 0;
  v_b_removed  integer := 0;
  v_b_created  integer := 0;
  v_a_pool     group_pool;
  v_b_pool     group_pool;
begin
  if p_app_a = p_app_b then
    raise exception 'an applicant cannot be swapped with themselves' using errcode = 'P0001';
  end if;

  select cycle_id, stage, status into v_a_cycle, v_a_stage, v_a_status
  from applications where id = p_app_a;
  select cycle_id, stage, status into v_b_cycle, v_b_stage, v_b_status
  from applications where id = p_app_b;

  if v_a_cycle is null or v_b_cycle is null then
    raise exception 'applicant not found';
  end if;
  if v_a_cycle <> v_b_cycle then
    raise exception 'applicants belong to different cycles';
  end if;
  if v_a_stage <> p_stage or v_b_stage <> p_stage then
    raise exception 'both applicants must be in the % round', p_stage using errcode = 'P0001';
  end if;
  if v_a_status = 'withdrawn' or v_b_status = 'withdrawn' then
    raise exception 'withdrawn applicants cannot be grouped' using errcode = 'P0001';
  end if;

  select m.group_id, g.label into v_a_group, v_a_label
  from pnm_group_members m
  join pnm_groups g on g.id = m.group_id and g.stage = m.stage
  where m.application_id = p_app_a and m.stage = p_stage;

  select m.group_id, g.label into v_b_group, v_b_label
  from pnm_group_members m
  join pnm_groups g on g.id = m.group_id and g.stage = m.stage
  where m.application_id = p_app_b and m.stage = p_stage;

  if v_a_group is null or v_b_group is null then
    raise exception 'both applicants must already be in a group to swap; move one instead'
      using errcode = 'P0001';
  end if;

  if v_a_group = v_b_group then
    return jsonb_build_object(
      'swapped', false,
      'a_from_group_id', v_a_group,
      'a_to_group_id', v_a_group,
      'b_from_group_id', v_b_group,
      'b_to_group_id', v_b_group,
      'assignments_removed', 0,
      'assignments_created', 0
    );
  end if;

  select current_phase into v_phase from cycles where id = v_a_cycle;
  if v_phase not in ('setup', 'grading') then
    raise exception 'applicants can only be moved during the setup or grading phases'
      using errcode = 'P0001';
  end if;

  -- Both out, then both in. Each group ends at the count it started with, so
  -- the capacity trigger passes even when both groups are full.
  delete from pnm_group_members
  where stage = p_stage and application_id in (p_app_a, p_app_b);

  insert into pnm_group_members (group_id, stage, application_id) values
    (v_b_group, p_stage, p_app_a),
    (v_a_group, p_stage, p_app_b);

  select removed, created into v_a_removed, v_a_created
  from reconcile_pnm_group_assignments(p_app_a, v_a_group, v_b_group, p_stage);

  select removed, created into v_b_removed, v_b_created
  from reconcile_pnm_group_assignments(p_app_b, v_b_group, v_a_group, p_stage);

  -- Both sides: a cross-pool swap turns BOTH groups mixed, and a swap that
  -- restores purity drops both back out of it.
  v_a_pool := sync_pnm_group_pool(v_a_group);
  v_b_pool := sync_pnm_group_pool(v_b_group);

  insert into application_events (application_id, actor_id, note) values
    (p_app_a, p_actor, format('Swapped from %s to %s (%s)', v_a_label, v_b_label, p_stage)),
    (p_app_b, p_actor, format('Swapped from %s to %s (%s)', v_b_label, v_a_label, p_stage));

  return jsonb_build_object(
    'swapped', true,
    'a_from_group_id', v_a_group,
    'a_to_group_id', v_b_group,
    'a_from_group_pool', v_a_pool,
    'b_from_group_id', v_b_group,
    'b_to_group_id', v_a_group,
    'b_from_group_pool', v_b_pool,
    'assignments_removed', v_a_removed + v_b_removed,
    'assignments_created', v_a_created + v_b_created
  );
end;
$$;

revoke all on function swap_pnm_group_members_core(uuid, uuid, stage, uuid)
  from public, anon, authenticated, service_role;

create or replace function swap_pnm_group_members_for_actor(
  p_app_a uuid,
  p_app_b uuid,
  p_stage stage,
  p_actor uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'swap_pnm_group_members_for_actor is callable only by the service role' using errcode = '42501';
  end if;
  return swap_pnm_group_members_core(p_app_a, p_app_b, p_stage, p_actor);
end;
$$;

revoke all on function swap_pnm_group_members_for_actor(uuid, uuid, stage, uuid) from public, anon, authenticated;
grant execute on function swap_pnm_group_members_for_actor(uuid, uuid, stage, uuid) to service_role;


-- ---------------------------------------------------------------------------
-- Final round scheduling (1:1, so slots rather than groups)
-- ---------------------------------------------------------------------------


-- ---------------------------------------------------------------------------
-- Audit trail for stage and status changes
-- ---------------------------------------------------------------------------

-- Advance / accept / reject are irreversible in practice. Recording who did it
-- costs one table and answers the question that always gets asked later.
create table application_events (
  id             uuid primary key default gen_random_uuid(),
  application_id uuid not null references applications(id) on delete cascade,
  actor_id       uuid references users(id) on delete set null,
  from_stage     stage,
  to_stage       stage,
  from_status    application_status,
  to_status      application_status,
  note           text,
  occurred_at    timestamptz not null default now()
);

create index application_events_idx on application_events (application_id, occurred_at);

-- Book, move or (with no slot) cancel one applicant's interview, in one step so
-- two people can't take the last place. p_self is the applicant doing it
-- themselves: only while sign-up is open, and not within 24 hours of the
-- interview they already have. Otherwise it is an admin.
create or replace function set_interview_booking_for_actor(
  p_application uuid,
  p_slot        uuid,
  p_actor       uuid,
  p_self        boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_app     applications%rowtype;
  v_cycle   cycles%rowtype;
  v_current interview_slots%rowtype;
  v_slot    interview_slots%rowtype;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'set_interview_booking_for_actor is callable only by the service role' using errcode = '42501';
  end if;

  -- The lock makes a double click, or a withdrawal at the same moment, wait.
  select * into v_app from applications where id = p_application for update;
  if not found then
    raise exception 'Application not found.' using errcode = 'P0001';
  end if;
  select * into v_cycle from cycles where id = v_app.cycle_id;
  if v_cycle.current_stage <> 'group_showcase' then
    raise exception 'Interviews can only be booked during the final round.' using errcode = 'P0001';
  end if;
  if p_self and not v_cycle.interviews_open then
    raise exception 'Interview sign-up is closed.' using errcode = 'P0001';
  end if;

  select s.* into v_current
    from interview_bookings b join interview_slots s on s.id = b.slot_id
   where b.application_id = p_application;
  if p_self and v_current.starts_at < now() + interval '24 hours' then
    raise exception 'Your interview is less than 24 hours away. Contact us to change it.' using errcode = 'P0001';
  end if;

  if p_slot is null then
    if v_current.id is not null then
      delete from interview_bookings where application_id = p_application;
      insert into application_events (application_id, actor_id, note)
      values (p_application, p_actor, 'Interview cancelled');
    end if;
    return;
  end if;

  -- A decision moves someone on, or out, before it is announced. Until the cycle
  -- moves too they book like anyone else: a refusal would tell them.
  if v_app.status = 'withdrawn' or least(v_app.stage, v_cycle.current_stage) <> 'group_showcase' then
    raise exception 'This applicant is not in the final round.' using errcode = 'P0001';
  end if;
  if v_current.id = p_slot then
    return;
  end if;

  select * into v_slot from interview_slots where id = p_slot and cycle_id = v_app.cycle_id for update;
  if not found or (p_self and v_slot.starts_at <= now()) then
    raise exception 'That time is no longer available. Pick another.' using errcode = 'P0001';
  end if;
  if (select count(*) from interview_bookings where slot_id = p_slot) >= v_slot.capacity then
    raise exception 'That time was just taken. Pick another.' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from session_signups g join round_sessions s on s.id = g.session_id
     where g.application_id = p_application
       and s.starts_at < v_slot.starts_at + make_interval(mins => v_slot.minutes)
       and v_slot.starts_at < s.starts_at + make_interval(mins => s.minutes)
  ) then
    raise exception 'That overlaps another session. Pick another time.' using errcode = 'P0001';
  end if;

  insert into interview_bookings (application_id, slot_id) values (p_application, p_slot)
  on conflict (application_id) do update set slot_id = excluded.slot_id, created_at = now();
  insert into application_events (application_id, actor_id, note)
  values (p_application, p_actor, 'Interview booked for '
          || to_char(v_slot.starts_at at time zone 'America/Los_Angeles', 'FMMon FMDD, FMHH12:MI AM'));
end;
$$;

revoke all on function set_interview_booking_for_actor(uuid, uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function set_interview_booking_for_actor(uuid, uuid, uuid, boolean) to service_role;

-- Someone who withdraws, or is put back a round, gives up an interview still to
-- come. One that has happened stays on record. Being rejected gives up nothing:
-- it isn't announced until the Decision round, and a booking that vanished would
-- tell them.
create or replace function release_interview_booking() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'withdrawn' or new.stage in ('application', 'coffee_chat') then
    delete from interview_bookings b using interview_slots s
     where b.application_id = new.id and s.id = b.slot_id and s.starts_at > now();
  end if;
  return new;
end;
$$;

revoke all on function release_interview_booking() from public, anon, authenticated;

create trigger release_interview_booking_trg after update of status, stage on applications
  for each row execute function release_interview_booking();

-- Whether applicants can sign up for this kind of session.
create or replace function session_signup_open(p_cycle cycles, p_session round_sessions)
returns boolean
language sql
immutable
set search_path = public
as $$
  select case
    when p_session.is_makeup then p_cycle.makeups_open
    when p_session.stage = 'coffee_chat' then p_cycle.coffee_chats_open
    else p_cycle.showcases_open
  end;
$$;

revoke all on function session_signup_open(cycles, round_sessions) from public, anon, authenticated;

-- Take someone out of a group because they are leaving its session.
create or replace function leave_session_group(p_application uuid, p_group uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_stage stage;
begin
  delete from pnm_group_members where application_id = p_application and group_id = p_group
  returning stage into v_stage;
  if found then
    perform reconcile_pnm_group_assignments(p_application, p_group, null, v_stage);
    perform sync_pnm_group_pool(p_group);
  end if;
end;
$$;

revoke all on function leave_session_group(uuid, uuid) from public, anon, authenticated;

-- Whoever is put in a session's group is signed up for that session, however
-- they got there: drawn, moved, swapped or placed by hand. A group with no
-- session takes them out of one still to come.
create or replace function follow_group_session() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_session round_sessions%rowtype;
begin
  select s.* into v_session from round_sessions s join pnm_groups g on g.session_id = s.id where g.id = new.group_id;
  if v_session.id is null then
    delete from session_signups g using round_sessions s
     where g.application_id = new.application_id and g.stage = new.stage
       and s.id = g.session_id and s.starts_at > now();
    return new;
  end if;
  if exists (
    select 1 from session_signups where application_id = new.application_id and session_id = v_session.id
  ) then
    return new;
  end if;
  if exists (
    select 1 from interview_bookings b join interview_slots i on i.id = b.slot_id
     where b.application_id = new.application_id
       and i.starts_at < v_session.starts_at + make_interval(mins => v_session.minutes)
       and v_session.starts_at < i.starts_at + make_interval(mins => i.minutes)
  ) then
    raise exception 'That session overlaps their interview.' using errcode = 'P0001';
  end if;
  insert into session_signups (application_id, stage, session_id)
  values (new.application_id, new.stage, v_session.id)
  on conflict (application_id, stage) do update set session_id = excluded.session_id, created_at = now();
  return new;
end;
$$;

revoke all on function follow_group_session() from public, anon, authenticated;

create trigger follow_group_session_trg after insert on pnm_group_members
  for each row execute function follow_group_session();

-- Put one applicant in a session, move them or (with no session) take them out.
-- A session takes any number of people. The round is the one they are in now.
-- p_self is the applicant doing it themselves: only while that kind of session is
-- open, and not within 24 hours of the one they already have. Someone who missed
-- a regular session can still pick a make-up. Otherwise it is an admin.
create or replace function set_session_signup_for_actor(
  p_application uuid,
  p_session     uuid,
  p_actor       uuid,
  p_self        boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_app     applications%rowtype;
  v_cycle   cycles%rowtype;
  v_current round_sessions%rowtype;
  v_session round_sessions%rowtype;
  v_missed  boolean := false;
  v_group   uuid;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'set_session_signup_for_actor is callable only by the service role' using errcode = '42501';
  end if;

  -- The lock makes a double click, or a withdrawal at the same moment, wait.
  select * into v_app from applications where id = p_application for update;
  if not found then
    raise exception 'Application not found.' using errcode = 'P0001';
  end if;
  select * into v_cycle from cycles where id = v_app.cycle_id;
  -- A decision moves someone on, or out, before it is announced. Until the cycle
  -- moves too they sign up like anyone else: a refusal would tell them.
  v_app.stage := least(v_app.stage, v_cycle.current_stage);
  if v_app.status = 'withdrawn' or v_app.stage <> v_cycle.current_stage
     or v_app.stage not in ('coffee_chat', 'group_showcase') then
    raise exception 'This applicant is not in a round with sessions.' using errcode = 'P0001';
  end if;

  select s.* into v_current
    from session_signups g join round_sessions s on s.id = g.session_id
   where g.application_id = p_application and g.stage = v_app.stage;

  if p_self then
    if exists (select 1 from round_attendance where application_id = p_application and stage = v_app.stage) then
      raise exception 'You have already checked in for this round.' using errcode = 'P0001';
    end if;
    v_missed := not v_current.is_makeup
      and v_current.starts_at + make_interval(mins => v_current.minutes) <= now();
    if v_current.id is not null and not v_missed then
      if v_current.starts_at < now() + interval '24 hours' then
        raise exception 'Your session is less than 24 hours away. Contact us to change it.' using errcode = 'P0001';
      end if;
      if exists (select 1 from pnm_groups where session_id = v_current.id) then
        raise exception 'The groups for your session are set. Contact us to change it.' using errcode = 'P0001';
      end if;
      if not session_signup_open(v_cycle, v_current) then
        raise exception 'Sign-up is closed. Contact us to change your session.' using errcode = 'P0001';
      end if;
    end if;
  end if;

  -- A group goes with its session, so changing one leaves the other. Picking a
  -- session also leaves a group that has none.
  if v_current.id is distinct from p_session then
    select m.group_id into v_group from pnm_group_members m join pnm_groups g on g.id = m.group_id
     where m.application_id = p_application and m.stage = v_app.stage
       and (g.session_id = v_current.id or (p_session is not null and g.session_id is distinct from p_session));
  end if;

  if p_session is null then
    if v_missed then
      raise exception 'That session is over. Pick a make-up instead.' using errcode = 'P0001';
    end if;
    if v_current.id is not null then
      perform leave_session_group(p_application, v_group);
      delete from session_signups where application_id = p_application and stage = v_app.stage;
      insert into application_events (application_id, actor_id, note)
      values (p_application, p_actor, 'Session cancelled');
    end if;
    return;
  end if;
  if v_current.id = p_session then
    return;
  end if;

  -- The lock waits for a draw of this session's groups, and holds off the next.
  select * into v_session from round_sessions
   where id = p_session and cycle_id = v_app.cycle_id and stage = v_app.stage for update;
  if not found or (p_self and v_session.starts_at <= now()) then
    raise exception 'That session is no longer available. Pick another.' using errcode = 'P0001';
  end if;
  if p_self and not session_signup_open(v_cycle, v_session) then
    raise exception 'Sign-up is closed.' using errcode = 'P0001';
  end if;
  if v_missed and not v_session.is_makeup then
    raise exception 'You missed your session. Pick a make-up instead.' using errcode = 'P0001';
  end if;
  if p_self and exists (select 1 from pnm_groups where session_id = p_session) then
    raise exception 'The groups for that session are already set. Contact us to join it.' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from interview_bookings b join interview_slots s on s.id = b.slot_id
     where b.application_id = p_application
       and s.starts_at < v_session.starts_at + make_interval(mins => v_session.minutes)
       and v_session.starts_at < s.starts_at + make_interval(mins => s.minutes)
  ) then
    raise exception 'That overlaps the interview. Pick another time.' using errcode = 'P0001';
  end if;

  perform leave_session_group(p_application, v_group);
  insert into session_signups (application_id, stage, session_id) values (p_application, v_app.stage, p_session)
  on conflict (application_id, stage) do update set session_id = excluded.session_id, created_at = now();
  insert into application_events (application_id, actor_id, note)
  values (p_application, p_actor, format('Signed up for the %s on %s',
          case when v_session.is_makeup then 'make-up coffee chat'
               when v_session.stage = 'coffee_chat' then 'coffee chat' else 'showcase' end,
          to_char(v_session.starts_at at time zone 'America/Los_Angeles', 'FMMon FMDD, FMHH12:MI AM')));
end;
$$;

revoke all on function set_session_signup_for_actor(uuid, uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function set_session_signup_for_actor(uuid, uuid, uuid, boolean) to service_role;

-- Someone who withdraws, or is put back a round, gives up a session still to come
-- and their place in its groups. One that has happened stays on record. Being
-- rejected gives up neither before the Decision round: losing the session would
-- tell them, and leaving the group would tell its members. Admins don't see
-- rejected people in groups anyway (inRound in server/src/authz/policies.ts).
create or replace function release_session_signup() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform leave_session_group(new.id, m.group_id)
     from pnm_group_members m
     join pnm_groups g on g.id = m.group_id
     join round_sessions s on s.id = g.session_id
    where m.application_id = new.id and s.starts_at > now()
      and (new.status = 'withdrawn' or new.stage < m.stage);
  delete from session_signups g using round_sessions s
   where g.application_id = new.id and s.id = g.session_id and s.starts_at > now()
     and (new.status = 'withdrawn' or new.stage < g.stage);
  return new;
end;
$$;

revoke all on function release_session_signup() from public, anon, authenticated;

create trigger release_session_signup_trg after update of status, stage on applications
  for each row execute function release_session_signup();

-- Put someone on an interview or take them off. Any number can be on one.
-- p_slot is the time the caller was looking at: an interview that has moved
-- since is refused, not silently accepted at its new time.
-- p_self is a member doing it for themselves, only until the interview starts.
create or replace function set_interviewer(
  p_application uuid,
  p_slot        uuid,
  p_user        uuid,
  p_on          boolean,
  p_self        boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_slot  interview_slots%rowtype;
  v_cycle cycles%rowtype;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'set_interviewer is callable only by the service role' using errcode = '42501';
  end if;

  perform 1 from interview_bookings where application_id = p_application and slot_id = p_slot for update;
  if not found then
    raise exception 'This interview was moved or cancelled. Check the list again.' using errcode = 'P0001';
  end if;
  select * into v_slot from interview_slots where id = p_slot;
  select * into v_cycle from cycles where id = v_slot.cycle_id;
  if v_cycle.current_stage <> 'group_showcase' then
    raise exception 'Interviewers can only be changed during the final round.' using errcode = 'P0001';
  end if;
  if p_self and v_slot.starts_at <= now() then
    raise exception 'This interview has already started. Ask an admin to change it.' using errcode = 'P0001';
  end if;

  if not p_on then
    delete from interview_interviewers where application_id = p_application and user_id = p_user;
    return;
  end if;

  -- The lock keeps one person from taking two overlapping interviews at once.
  perform 1 from users
    where id = p_user and is_active and role in ('admin', 'member') for no key update;
  if not found then
    raise exception 'Only active staff can interview.' using errcode = 'P0001';
  end if;
  if exists (select 1 from interview_interviewers where application_id = p_application and user_id = p_user) then
    return;
  end if;
  if exists (
    select 1
      from interview_interviewers i
      join interview_bookings b on b.application_id = i.application_id
      join interview_slots s on s.id = b.slot_id
     where i.user_id = p_user
       and s.starts_at < v_slot.starts_at + make_interval(mins => v_slot.minutes)
       and v_slot.starts_at < s.starts_at + make_interval(mins => s.minutes)
  ) then
    raise exception 'That overlaps another interview they are on.' using errcode = 'P0001';
  end if;

  insert into interview_interviewers (application_id, user_id) values (p_application, p_user);
end;
$$;

revoke all on function set_interviewer(uuid, uuid, uuid, boolean, boolean) from public, anon, authenticated;
grant execute on function set_interviewer(uuid, uuid, uuid, boolean, boolean) to service_role;

-- An interview at a new time needs interviewers who can make that time.
create or replace function release_moved_interviewers() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from interview_interviewers where application_id = new.application_id;
  return new;
end;
$$;

revoke all on function release_moved_interviewers() from public, anon, authenticated;

create trigger release_moved_interviewers_trg after update of slot_id on interview_bookings
  for each row when (new.slot_id is distinct from old.slot_id)
  execute function release_moved_interviewers();

-- Someone who is no longer active staff gives up interviews still to come.
create or replace function release_former_interviewer() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from interview_interviewers i using interview_bookings b, interview_slots s
   where i.user_id = new.id and b.application_id = i.application_id
     and s.id = b.slot_id and s.starts_at > now();
  return new;
end;
$$;

revoke all on function release_former_interviewer() from public, anon, authenticated;

create trigger release_former_interviewer_trg after update of role, is_active on users
  for each row when (not new.is_active or new.role = 'applicant')
  execute function release_former_interviewer();

-- Blanking actor_id is the one update allowed: it is what deleting a person's
-- account does to their history (actor_id is ON DELETE SET NULL).
create or replace function prevent_audit_mutation()
returns trigger as $$
begin
  if old.actor_id is not null and new.actor_id is null
     and to_jsonb(new) - 'actor_id' = to_jsonb(old) - 'actor_id' then
    return new;
  end if;
  raise exception 'application_events is append-only';
end;
$$ language plpgsql;

create trigger trg_prevent_audit_mutation
before update on application_events
for each row
execute function prevent_audit_mutation();

-- ---------------------------------------------------------------------------
-- Row level security: on everywhere, with no policies
-- ---------------------------------------------------------------------------
--
-- Only the Worker (service_role, which bypasses RLS) and the owner read or write
-- these tables; anon and authenticated have no privileges on them and no USAGE
-- on schema public (stages 3d and 4a). The policies that used to decide what a
-- browser session could see were dropped in stage 4c — the Worker's rules in
-- server/src/authz/ are the only ones.
--
-- RLS stays enabled on every table, without exception, as the backstop: with
-- no policies it lets nothing through, so a client role granted a table by
-- mistake would still read no row and change none. Enable it on every new
-- table too.
alter table users                       enable row level security;
alter table cycles                      enable row level security;
alter table questions                   enable row level security;
alter table applications                enable row level security;
alter table application_responses       enable row level security;
alter table documents                   enable row level security;
alter table reviews                     enable row level security;
alter table referrals                   enable row level security;
alter table review_assignments          enable row level security;
alter table pairwise_comparisons        enable row level security;
alter table pnm_groups                  enable row level security;
alter table pnm_group_members           enable row level security;
alter table pnm_group_hosts             enable row level security;
alter table round_attendance            enable row level security;
alter table application_events          enable row level security;


-- Staff edit their own name and photo through the Worker (server/src/data/team.ts
-- and avatars.ts), which writes only those columns.


-- ---------------------------------------------------------------------------
-- Name blinding
-- ---------------------------------------------------------------------------
--
-- Whether a member sees an applicant's name is the Worker's rule
-- (namesVisible in server/src/authz/policies.ts): blind in the resume round,
-- per the application's own cycle. The reviewer_applications view that masked
-- names for direct reads was dropped in stage 4b, once nothing but the Worker
-- could read the database.

-- ---------------------------------------------------------------------------
-- Staff allowlist, unlinked applications, and spreadsheet import
-- (identical to db/migrations/002; folded in so a fresh apply of this file
--  alone produces the current schema)
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- Who is allowed to be staff
-- ---------------------------------------------------------------------------
-- There is no email allowlist. Everyone signs up as an applicant (see
-- handle_new_user), and an admin grants a staff role afterwards by updating
-- users.role from the Team screen. The old staff_allowlist table and its
-- signup-time lookup were retired in 20261002000000_retire_staff_allowlist.sql.


-- ---------------------------------------------------------------------------
-- Applications can exist before their applicant does
-- ---------------------------------------------------------------------------

alter table applications alter column applicant_id drop not null;

-- Imports match on email, so it has to be unique within a cycle. This is also
-- what makes re-importing a corrected spreadsheet an update rather than a
-- duplicate.
create unique index if not exists applications_cycle_email_idx
  on applications (cycle_id, lower(email));

-- ---------------------------------------------------------------------------
-- Application form: save its steps, fields and questions (admin only)
-- ---------------------------------------------------------------------------

-- Whether anyone has given a question a non-blank answer.
create or replace function question_is_answered(p_question uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from application_responses r
    where r.question_id = p_question and btrim(coalesce(r.answer #>> '{}', '')) <> ''
  );
$$;

revoke all on function question_is_answered(uuid) from public, anon, authenticated, service_role;

-- Changes whenever the form does, and only then: cycles.updated_at also moves when
-- the phase does. Leaves out whether questions are answered, which applicants change.
create or replace function application_form_version(p_cycle uuid) returns text
language sql stable security definer set search_path = public as $$
  select md5(jsonb_build_array(c.form_layout, c.field_config, (
    select jsonb_agg(to_jsonb(q) order by q.position) from questions q where q.cycle_id = p_cycle
  ))::text)
  from cycles c where c.id = p_cycle;
$$;

revoke all on function application_form_version(uuid) from public, anon, authenticated, service_role;

-- The form as the builder edits it: its layout and fields, every question, archived ones included, with
-- whether anyone has answered it, and how many people have applied.
create or replace function read_application_form(p_cycle uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'version', application_form_version(p_cycle),
    'layout', (select form_layout from cycles where id = p_cycle),
    'field_config', (select field_config from cycles where id = p_cycle),
    'applications', (select count(*) from applications where cycle_id = p_cycle),
    'questions', coalesce((
      select jsonb_agg(to_jsonb(q) || jsonb_build_object('answered', question_is_answered(q.id)) order by q.position)
      from questions q where q.cycle_id = p_cycle
    ), '[]'::jsonb)
  );
$$;

revoke all on function read_application_form(uuid) from public, anon, authenticated;
grant execute on function read_application_form(uuid) to service_role;

-- Save a cycle's whole application form in one transaction: the step layout, which
-- standard fields it asks for, and its ordered questions. Questions are matched by
-- `key`, which the layout refers to; the Worker has already checked the two agree.
--
-- Once a question has been answered, what those answers mean is protected here, not
-- only in the browser: its type and existing options stay, and leaving it out of the
-- form archives it. Only a question nobody has answered is deleted.
--
-- `p_seen` is the version the page loaded. If the form has changed since, nothing is
-- saved. Null, from a page opened before this check, saves as it did.
create or replace function save_application_form(
  p_cycle        uuid,
  p_layout       jsonb,
  p_field_config jsonb,
  p_questions    jsonb,
  p_seen         text default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  item     jsonb;
  idx      int := 0;
  q        questions%rowtype;
  v_type   text;
  v_opts   jsonb;
begin
  perform 1 from cycles where id = p_cycle for update;
  if not found then
    raise exception 'No such cycle.' using errcode = '22000';
  end if;
  -- Under the lock, so of two saves at once the second sees the first.
  if p_seen <> application_form_version(p_cycle) then
    raise exception 'This form was changed by someone else since you opened it. Your version is still here.' using errcode = 'PT412';
  end if;

  -- Out of the way, so renumbering cannot collide with unique (cycle_id, position).
  update questions set position = position + 1000 where cycle_id = p_cycle;

  for item in select * from jsonb_array_elements(p_questions) loop
    v_type := item ->> 'type';
    v_opts := coalesce(item -> 'options', '[]'::jsonb);

    select * into q from questions where cycle_id = p_cycle and key = item ->> 'key';
    if found and question_is_answered(q.id) then
      if q.type <> v_type then
        raise exception 'People have answered "%", so its answer type can''t change.', q.prompt using errcode = '22000';
      end if;
      if not v_opts @> q.options then
        raise exception 'People have answered "%", so its options can be added to but not changed or removed.', q.prompt
          using errcode = '22000';
      end if;
    end if;

    insert into questions (
      cycle_id, key, position, prompt, help_text, is_required, blind_visible, word_limit, type, options
    ) values (
      p_cycle, item ->> 'key', idx, item ->> 'prompt', nullif(item ->> 'help_text', ''),
      (item ->> 'is_required')::boolean, (item ->> 'blind_visible')::boolean,
      (item ->> 'word_limit')::smallint, v_type, v_opts
    )
    on conflict (cycle_id, key) do update set
      position = excluded.position, prompt = excluded.prompt, help_text = excluded.help_text,
      is_required = excluded.is_required, blind_visible = excluded.blind_visible,
      word_limit = excluded.word_limit, type = excluded.type, options = excluded.options,
      archived_at = null;
    idx := idx + 1;
  end loop;

  delete from questions
  where cycle_id = p_cycle and position >= 1000 and not question_is_answered(id);

  -- What is left at 1000 and up was answered and then taken off the form.
  update questions x
  set archived_at = coalesce(x.archived_at, now()), position = idx + r.n
  from (
    select id, (row_number() over (order by position) - 1)::int as n
    from questions where cycle_id = p_cycle and position >= 1000
  ) r
  where x.id = r.id;

  update cycles set form_layout = p_layout, field_config = p_field_config where id = p_cycle;
end;
$$;

revoke all on function save_application_form(uuid, jsonb, jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function save_application_form(uuid, jsonb, jsonb, jsonb, text) to service_role;


-- ---------------------------------------------------------------------------
-- Cycle lifecycle (identical to db/migrations/004)
-- ---------------------------------------------------------------------------

-- The Worker reads cycles with the service key.
grant select on cycles to service_role;

-- "How did you hear about us?" was a standard field with fixed options. New forms
-- ask it as an ordinary question, so its options can be edited. A cycle that
-- already has answers in applications.hear_about keeps the standard field.
create or replace function hear_about_as_question(p_cycle uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from applications where cycle_id = p_cycle)
     or exists (select 1 from cycles where id = p_cycle and field_config #>> '{hear_about,enabled}' = 'false') then
    return;
  end if;

  -- Hidden from blind review, as the standard field was.
  insert into questions (cycle_id, key, position, prompt, is_scored, is_required, blind_visible, type, options)
  select p_cycle, 'hear_about', coalesce(max(position), -1) + 1,
         'How did you hear about The Bruin Group?', false, false, false, 'checkbox',
         '["Friend or current member", "TBG Professional Event", "Enormous Activity Fair", "Social media", "Other"]'::jsonb
  from questions where cycle_id = p_cycle
  on conflict (cycle_id, key) do nothing;

  update cycles
  set field_config = field_config || '{"hear_about": {"enabled": false}}'::jsonb
  where id = p_cycle;
end;
$$;

revoke all on function hear_about_as_question(uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Create a cycle, with its prompts
-- ---------------------------------------------------------------------------

create or replace function create_cycle(
  p_name                  text,
  p_season                season,
  p_year                  smallint,
  p_applications_open_at  timestamptz,
  p_applications_close_at timestamptz,
  p_decisions_release_at  timestamptz default null,
  p_activate              boolean default false,
  p_copy_questions_from   uuid default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  new_id     uuid;
  source     uuid;
  copied     integer := 0;
begin

  if coalesce(trim(p_name), '') = '' then
    raise exception 'The cycle needs a name.' using errcode = '22000';
  end if;

  if p_applications_close_at <= p_applications_open_at then
    raise exception 'Applications must close after they open.' using errcode = '22000';
  end if;

  if exists (select 1 from cycles where season = p_season and year = p_year) then
    raise exception 'A % % cycle already exists.', p_season, p_year using errcode = '23505';
  end if;

  insert into cycles (
    name, season, year, current_stage,
    applications_open_at, applications_close_at,
    round_started_at, round_ends_at, decisions_release_at,
    is_active
  ) values (
    trim(p_name), p_season, p_year, 'application',
    p_applications_open_at, p_applications_close_at,
    p_applications_open_at, p_applications_close_at, p_decisions_release_at,
    false
  )
  returning id into new_id;

  -- Prompts: copy the ones given, else the most recent cycle's, else defaults.
  source := coalesce(
    p_copy_questions_from,
    (select c.id from cycles c
      where c.id <> new_id and exists (select 1 from questions q where q.cycle_id = c.id)
      order by c.year desc, c.created_at desc
      limit 1)
  );

  if source is not null then
    insert into questions (cycle_id, key, position, prompt, help_text, is_scored, is_required, word_limit, type, options, blind_visible)
    select new_id, key, position, prompt, help_text, is_scored, is_required, word_limit, type, options, blind_visible
    from questions where cycle_id = source and archived_at is null;
    get diagnostics copied = row_count;
  end if;

  -- The rest of the form comes with the prompts it was laid out around.
  if copied > 0 then
    update cycles n
    set field_config = c.field_config,
        form_layout = replace(c.form_layout::text, '"hear_about"', '"q:hear_about"')::jsonb
    from cycles c
    where n.id = new_id and c.id = source;
  else
    insert into questions (cycle_id, key, position, prompt, is_scored, is_required, word_limit, type, options, blind_visible) values
      (new_id, 'why_tbg', 0, 'Why The Bruin Group?', true, true, 250, 'text', '[]'::jsonb, true),
      (new_id, 'why_consulting', 1, 'Why Consulting?', true, true, 250, 'text', '[]'::jsonb, true),
      (new_id, 'fun', 2, 'Tell us something about you that would not show up on a resume.', false, false, 150, 'text', '[]'::jsonb, true),
      (new_id, 'additional_comments', 3, 'Anything else you would like us to know?', false, false, 200, 'text', '[]'::jsonb, false);
    copied := 4;
  end if;

  perform hear_about_as_question(new_id);
  select count(*) into copied from questions where cycle_id = new_id;

  if p_activate then
    update cycles set is_active = false where is_active and id <> new_id;
    update cycles set is_active = true where id = new_id;
  end if;

  return jsonb_build_object(
    'id', new_id,
    'questions_created', copied,
    'copied_from', source,
    'activated', p_activate
  );
end;
$$;

revoke all on function create_cycle(text, season, smallint, timestamptz, timestamptz, timestamptz, boolean, uuid) from public, anon, authenticated;
grant execute on function create_cycle(text, season, smallint, timestamptz, timestamptz, timestamptz, boolean, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Switch which cycle is live
-- ---------------------------------------------------------------------------

-- One statement, one transaction. Two client calls would trip the single-active
-- unique index in between, or leave no active cycle if the second one failed.
create or replace function activate_cycle(p_cycle uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin

  if not exists (select 1 from cycles where id = p_cycle) then
    raise exception 'No such cycle.' using errcode = '22000';
  end if;

  update cycles set is_active = false where is_active and id <> p_cycle;
  update cycles set is_active = true where id = p_cycle;

  return jsonb_build_object('id', p_cycle, 'active', true);
end;
$$;

revoke all on function activate_cycle(uuid) from public, anon, authenticated;
grant execute on function activate_cycle(uuid) to service_role;

create or replace function close_cycle(p_cycle uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin

  if not exists (select 1 from cycles where id = p_cycle) then
    raise exception 'No such cycle.' using errcode = '22000';
  end if;

  update cycles
  set is_active = false,
      updated_at = now()
  where id = p_cycle;

  return jsonb_build_object('id', p_cycle, 'active', false);
end;
$$;

revoke all on function close_cycle(uuid) from public, anon, authenticated;
grant execute on function close_cycle(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Permanently delete a cycle (identical to db/migrations/020)
-- ---------------------------------------------------------------------------

-- Hard delete. The FK graph cascades every cycle-scoped row. The cohort's
-- document blobs in storage.objects are NOT reached by any FK cascade, and SQL
-- cannot delete them either — Supabase rejects direct DML on the storage tables
-- (42501: "Direct deletion from storage tables is not allowed"). So this returns
-- their paths in `storage_paths` and the caller removes the bytes through the
-- Storage API. The live cycle is refused; close it first. One transaction, so
-- the row deletes are all-or-nothing.
create or replace function delete_cycle(p_cycle uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_paths text[];
begin

  if not exists (select 1 from cycles where id = p_cycle) then
    raise exception 'No such cycle.' using errcode = '22000';
  end if;

  if exists (select 1 from cycles where id = p_cycle and is_active) then
    raise exception 'Close the cycle before deleting it.' using errcode = '42501';
  end if;

  -- Gather storage object paths before deleting the document rows; the caller
  -- removes the bytes through the Storage API using these paths.
  select coalesce(array_agg(d.storage_path), '{}')
    into v_paths
    from documents d
    join applications a on a.id = d.application_id
   where a.cycle_id = p_cycle;

  -- Delete applications first so application_responses cascade away before the
  -- cycle cascade reaches questions.
  delete from applications where cycle_id = p_cycle;

  -- Cascades questions, referrals, pairwise_comparisons, pnm_groups,
  -- round_categories, rubric_bands (all ON DELETE CASCADE).
  delete from cycles where id = p_cycle;

  return jsonb_build_object(
    'id', p_cycle,
    'deleted', true,
    'storage_paths', to_jsonb(v_paths)
  );
end;
$$;

revoke all on function delete_cycle(uuid) from public, anon, authenticated;
grant execute on function delete_cycle(uuid) to service_role;


-- ---------------------------------------------------------------------------
-- Staff email domains (identical to db/migrations/005)
-- ---------------------------------------------------------------------------

create table if not exists staff_email_domains (
  domain   citext primary key,
  note     text,
  added_at timestamptz not null default now()
);

comment on table staff_email_domains is
  'Domains permitted to hold admin/member roles. Empty means unrestricted.';

alter table staff_email_domains enable row level security;


create or replace function email_domain_allows_staff(p_email citext) returns boolean
language sql stable security definer set search_path = public as $$
  select
    not exists (select 1 from staff_email_domains)
    or exists (
      select 1 from staff_email_domains d
      where d.domain = split_part(lower(p_email::text), '@', 2)::citext
    );
$$;

comment on function email_domain_allows_staff(citext) is
  'True if this address may hold a staff role. Always true while no domains are configured.';

-- ---------------------------------------------------------------------------
-- Enforce it wherever a staff role can be set
-- ---------------------------------------------------------------------------

create or replace function enforce_staff_email_domain() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.role in ('admin', 'member') and not email_domain_allows_staff(new.email) then
    raise exception
      'Staff roles are limited to approved email domains; % is not on one.', new.email
      using errcode = '42501',
            hint = 'Add the domain to staff_email_domains, or use a club address.';
  end if;
  return new;
end;
$$;

drop trigger if exists users_staff_domain on users;
create trigger users_staff_domain
  before insert or update of role, email on users
  for each row execute function enforce_staff_email_domain();

-- ---------------------------------------------------------------------------
-- Signup: every new account is an applicant
-- ---------------------------------------------------------------------------

create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  first_name text := btrim(coalesce(new.raw_user_meta_data ->> 'first_name', ''));
  last_name  text := btrim(coalesce(new.raw_user_meta_data ->> 'last_name', ''));
begin
  -- Every signup is an applicant. Staff roles are granted afterwards by an admin
  -- updating users.role, never at account creation. Names come only from the
  -- signup form.
  --
  -- Nothing is claimed here: the address is not proven to be theirs, so an
  -- imported application that matches it stays unlinked (#178).
  insert into public.users (id, first_name, last_name, email, role)
  values (
    new.id,
    coalesce(nullif(first_name, ''), split_part(new.email, '@', 1)),
    last_name,
    new.email,
    'applicant'
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

-- Supabase writes signups to auth.users, which nothing else can reference.
-- Without this mirror, a new signup has no public.users row and every foreign
-- key that points at it fails. Name fields come from the signup metadata; the
-- role always starts as 'applicant' and is raised by an admin from the team
-- screen, so signing up can never make you staff.

create trigger on_auth_user_created after insert on auth.users
  for each row execute function handle_new_user();


-- ---------------------------------------------------------------------------
-- Scoring in the database (identical to db/migrations/006)
-- ---------------------------------------------------------------------------


-- ---------------------------------------------------------------------------
-- What each round scores
-- ---------------------------------------------------------------------------

create table if not exists round_categories (
  cycle_id uuid not null references cycles(id) on delete cascade,
  stage    stage not null,
  key      text not null check (key ~ '^[a-z0-9_]+$'),
  label    text not null,
  position smallint not null,
  primary key (cycle_id, stage, key),
  unique (cycle_id, stage, position)
);

comment on table round_categories is
  'The 1-5 dimensions scored at each round. A review is complete when all of them have a score.';

-- What a given score is supposed to mean. `category_key` is null when the band
-- applies to the whole round; the resume round differs per category, because a
-- resume and a written answer are not judged the same way.
create table if not exists rubric_bands (
  cycle_id     uuid not null references cycles(id) on delete cascade,
  stage        stage not null,
  category_key text,
  score        smallint not null check (score between 1 and 5),
  title        text not null,
  detail       text not null,
  unique (cycle_id, stage, category_key, score)
);

alter table round_categories enable row level security;
alter table rubric_bands enable row level security;


-- ---------------------------------------------------------------------------
-- Default round configuration
-- ---------------------------------------------------------------------------

-- The canonical categories and rubric bands a cycle starts with, factored into
-- a function so a brand-new cycle can seed *itself*. Applying this schema to an
-- empty database leaves `cycles` empty, so a top-level `insert ... from cycles`
-- would match zero rows and the first cycle created afterwards would inherit no
-- rubric at all — leaving every review in it incomplete forever. seed_round_config()
-- calls this for the first cycle ever; later cycles copy from an existing one.
create or replace function seed_default_round_config(p_cycle uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into round_categories (cycle_id, stage, key, label, position)
  select p_cycle, v.stage::stage, v.key, v.label, v.position
  from (values
    ('application',    'resume',             'Resume',                      0),
    ('application',    'why_tbg',            'Why The Bruin Group?',        1),
    ('application',    'why_consulting',     'Why Consulting?',             2),
    ('coffee_chat',    'overall',            'Overall Rating',              0),
    ('group_showcase', 'overall',            'Overall Rating',              0),
    ('final_round',    'resume_walkthrough', 'Walk Me Through Your Resume', 0),
    ('final_round',    'behavioral',         'Behavioral',                  1),
    ('final_round',    'case',               'Case',                        2),
    ('decision',       'overall',            'Overall Rating',              0)
  ) as v(stage, key, label, position)
  -- A stage the cycle already has categories for is left alone, so re-seeding
  -- never mixes new categories in beside old ones (migration 20260921000300).
  where not exists (
    select 1 from round_categories rc
    where rc.cycle_id = p_cycle and rc.stage = v.stage::stage
  )
  on conflict do nothing;

  insert into rubric_bands (cycle_id, stage, category_key, score, title, detail)
  select p_cycle, v.stage::stage, v.category_key, v.score, v.title, v.detail
  from (values
    -- Live rounds
    ('coffee_chat',null,5,'High',''),
    ('coffee_chat',null,4,'High Maybe',''),
    ('coffee_chat',null,3,'Maybe',''),
    ('coffee_chat',null,2,'Low Maybe',''),
    ('coffee_chat',null,1,'Low',''),
    ('group_showcase',null,5,'High',''),
    ('group_showcase',null,4,'High Maybe',''),
    ('group_showcase',null,3,'Maybe',''),
    ('group_showcase',null,2,'Low Maybe',''),
    ('group_showcase',null,1,'Low',''),
    ('final_round',null,5,'High',''),
    ('final_round',null,4,'High Maybe',''),
    ('final_round',null,3,'Maybe',''),
    ('final_round',null,2,'Low Maybe',''),
    ('final_round',null,1,'Low','')
  ) as v(stage, category_key, score, title, detail)
  on conflict do nothing;
end;
$$;

-- Backfill any cycle that already exists when this schema is (re-)applied over a
-- populated database. A no-op on a fresh database, where new cycles seed
-- themselves through seed_round_config() instead.
--
-- Final Round went from one "Overall Rating" to three sections. Every cycle
-- drops "overall" first so the seed gives it the sections (migrations
-- 20260921000300 and 20260921000400).
delete from round_categories
where stage = 'final_round'
  and key = 'overall';

do $$
declare c record;
begin
  for c in select id from cycles loop
    perform seed_default_round_config(c.id);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- One review's score
-- ---------------------------------------------------------------------------

-- `overall_score` averages every numeric entry in the review, matching what the
-- frontend did. `is_complete` is stricter: every category the round defines must
-- carry a number, so a review with three of four filled in is still in progress.
create or replace view review_scores as
with cat_counts as (
  select
    cycle_id,
    stage,
    count(*) as category_count,
    array_agg(key) as category_keys
  from round_categories
  group by cycle_id, stage
)
select
  r.id                as review_id,
  r.application_id,
  r.reviewer_id,
  r.stage,
  r.submitted_at,
  a.cycle_id,
  s.overall_score,
  s.scored_count,
  coalesce(cc.category_count, 0) as category_count,
  (
    coalesce(cc.category_count, 0) > 0
    and not exists (
      select 1
      from unnest(cc.category_keys) k
      where jsonb_typeof(r.scores -> k) is distinct from 'number'
    )
  ) as is_complete
from reviews r
join applications a on a.id = r.application_id
left join cat_counts cc on cc.cycle_id = a.cycle_id and cc.stage = r.stage
left join lateral (
  select
    avg((e.value)::numeric) as overall_score,
    count(*) as scored_count
  from jsonb_each(r.scores) e
  where jsonb_typeof(e.value) = 'number'
) s on true;

-- Only the Worker reads this (stage 4a); who may see scores is its rule
-- (requireStaff in server/src/data/scoring.ts). It used to filter on
-- is_staff(), which let the Worker through only via the stage-0 shim.
comment on view review_scores is
  'Per-review score metrics. Read by the Worker only; it decides who sees scores.';

-- Per application and round: the consensus number the deliberation screens show.
create or replace view application_scores as
select
  rs.application_id,
  rs.cycle_id,
  rs.stage,
  count(*) filter (where rs.submitted_at is not null and rs.is_complete) as complete_reviews,
  count(*)                                                                as total_reviews,
  avg(rs.overall_score) filter (where rs.submitted_at is not null and rs.is_complete) as mean_score,
  min(rs.overall_score) filter (where rs.submitted_at is not null and rs.is_complete) as low_score,
  max(rs.overall_score) filter (where rs.submitted_at is not null and rs.is_complete) as high_score
from review_scores rs
group by rs.application_id, rs.cycle_id, rs.stage;

comment on view application_scores is
  'Aggregated application score metrics per stage. Read by the Worker only; it decides who sees scores.';

-- ---------------------------------------------------------------------------
-- Calibrated ranking (Bradley-Terry)
-- ---------------------------------------------------------------------------

-- A faithful port of the TypeScript solver: gradient ascent on the log
-- likelihood with L2 regularization, then centered and squashed so scores land
-- in (0, 1) and are comparable within a pool.
--
-- The pool is every candidate who was in the application round — which is
-- every non-withdrawn candidate in the cycle, since all of them enter there. It
-- is NOT limited to those still at stage 'application'. That limit used to
-- apply, and because comparisons are kept only when both sides are in the pool,
-- advancing a candidate also discarded every comparison they took part in. The
-- rest were then re-solved over the leftovers and re-centred on a weaker mean,
-- so a candidate's strength rose as a side effect of other people advancing,
-- and anyone who had moved on lost theirs entirely. Callers that want only the
-- candidates still in the round filter the output; the evidence is not theirs
-- to filter. During the round itself everyone is at 'application', so this
-- changes nothing there.
--
-- Comparison indices are resolved once up front rather than per iteration —
-- 200 iterations over a few hundred comparisons is fine, 200 iterations of
-- array_position over the applicant list is not.
create or replace function application_rankings(
  p_cycle uuid,
  p_pool  applicant_pool default null
)
returns table (
  application_id   uuid,
  pool             applicant_pool,
  rank             integer,
  score            numeric,
  wins             integer,
  losses           integer,
  comparison_count integer,
  uncertainty      numeric
)
language plpgsql stable security definer set search_path = public as $$
declare
  pools      applicant_pool[];
  pool_name  applicant_pool;
  v_ids      uuid[];
  v_theta    double precision[];
  v_grad     double precision[];
  v_win_idx  integer[];
  v_lose_idx integer[];
  n          integer;
  m          integer;
  it         integer;
  k          integer;
  i          integer;
  lr         constant double precision := 0.08;
  reg        constant double precision := 0.2;
  iters      constant integer := 200;
  prob       double precision;
  resid      double precision;
  mean_theta double precision;
begin

  -- Results are returned per pool rather than collected in a temp table: a
  -- STABLE function may not write, and rank partitions by pool anyway, so each
  -- pool can be emitted as soon as it is solved.
  pools := case when p_pool is null
                then array['freshman', 'sophomore_plus']::applicant_pool[]
                else array[p_pool] end;

  foreach pool_name in array pools loop
    select array_agg(a.id order by a.id) into v_ids
    from applications a
    where a.cycle_id = p_cycle
      and a.status <> 'withdrawn'
      and a.pool = pool_name;

    n := coalesce(array_length(v_ids, 1), 0);
    continue when n = 0;

    -- Resolve each submitted comparison to a pair of array positions once.
    select
      array_agg(array_position(v_ids, c.winner_application_id)),
      array_agg(array_position(
        v_ids,
        case when c.winner_application_id = c.application_a_id
             then c.application_b_id else c.application_a_id end))
      into v_win_idx, v_lose_idx
    from pairwise_comparisons c
    where c.cycle_id = p_cycle
      and c.pool = pool_name
      and c.submitted_at is not null
      and c.winner_application_id is not null
      and c.application_a_id = any(v_ids)
      and c.application_b_id = any(v_ids);

    m := coalesce(array_length(v_win_idx, 1), 0);

    v_theta := array_fill(0::double precision, array[n]);

    for it in 1..iters loop
      v_grad := array_fill(0::double precision, array[n]);

      for k in 1..m loop
        prob  := 1.0 / (1.0 + exp(v_theta[v_lose_idx[k]] - v_theta[v_win_idx[k]]));
        resid := 1.0 - prob;
        v_grad[v_win_idx[k]]  := v_grad[v_win_idx[k]]  + resid;
        v_grad[v_lose_idx[k]] := v_grad[v_lose_idx[k]] - resid;
      end loop;

      for i in 1..n loop
        v_theta[i] := v_theta[i] + lr * (v_grad[i] - reg * v_theta[i]);
      end loop;
    end loop;

    select avg(t) into mean_theta from unnest(v_theta) t;

    return query
    select
      x.app_id,
      pool_name,
      (row_number() over (
         order by x.sc desc, x.cmp desc, x.app_id
       ))::integer,
      x.sc,
      x.w,
      x.l,
      x.cmp,
      x.unc
    from (
      -- `gs(idx)` rather than `i`: a bare `i` collides with the PL/pgSQL loop
      -- variable of the same name and Postgres refuses the ambiguity.
      select
        v_ids[gs.idx] as app_id,
        (1.0 / (1.0 + exp(-(v_theta[gs.idx] - mean_theta))))::numeric as sc,
        cnt.wins as w,
        cnt.losses as l,
        (cnt.wins + cnt.losses) as cmp,
        (1.0 / sqrt(cnt.wins + cnt.losses + 1))::numeric as unc
      from generate_series(1, n) as gs(idx)
      cross join lateral (
        select
          count(*) filter (where c.winner_application_id = v_ids[gs.idx])::integer as wins,
          count(*) filter (where c.winner_application_id <> v_ids[gs.idx])::integer as losses
        from pairwise_comparisons c
        where c.cycle_id = p_cycle
          and c.pool = pool_name
          and c.submitted_at is not null
          and c.winner_application_id is not null
          and v_ids[gs.idx] in (c.application_a_id, c.application_b_id)
      ) cnt
    ) x;
  end loop;
end;
$$;

revoke all on function application_rankings(uuid, applicant_pool) from public, anon, authenticated;
grant execute on function application_rankings(uuid, applicant_pool) to service_role;

-- ---------------------------------------------------------------------------
-- Restored in migration 056: these were defined only in migrations and were
-- missing from schema.sql, so a fresh apply produced a database the client
-- broke against on the scoring, deliberation and application-designer screens.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- Reviewer-bias-adjusted round scores (two-way additive model)
-- ---------------------------------------------------------------------------
--
-- The plain mean of a candidate's reviews conflates candidate quality with the
-- leniency/harshness of whoever happened to review them. We fit an additive
-- model over one round's complete reviews:
--
--     score_ij ≈ μ + candidate_i + reviewer_j
--
-- and report μ + candidate_i as the adjusted score — the candidate's standing
-- with each reviewer's bias removed. Solved by alternating means (cheap and
-- stable): with candidate effects held fixed, each reviewer effect is the mean
-- residual, and vice versa; a handful of passes converges.
--
-- Two robustness choices:
--   * Reviewer effects are RIDGE-regularized (divide by n_j + lambda), so a
--     reviewer with one or two reviews is shrunk toward "no bias" rather than
--     trusted to define their own scale from nothing.
--   * Reviewer effects are re-centered to mean zero every pass, which anchors
--     the model (μ + candidate_i lands on the original 1–5 score scale, so a
--     candidate seen by average-bias reviewers gets adjusted ≈ raw). The result
--     is clamped to [1, 5].
--
-- Caveat: the split between candidate and reviewer effects is only globally
-- comparable when the reviewer×candidate assignment graph is connected. With
-- disjoint assignment islands the per-island split is arbitrary up to a
-- constant; the global μ and zero-centering keep results sane but not provably
-- comparable across islands. For a single round of a club cohort this is
-- almost always fine.
-- The model above, for whoever gathers the observations: one entry per score in
-- each of p_candidate, p_scorer (indexes from 1) and p_score. Returns
-- μ + candidate_i for each candidate, not yet clamped.
create or replace function fit_candidate_scores(
  p_candidate    integer[],
  p_scorer       integer[],
  p_score        double precision[],
  p_n_candidates integer,
  p_n_scorers    integer
)
returns double precision[]
language plpgsql immutable security invoker set search_path = public as $$
declare
  mu     double precision;
  c      double precision[] := array_fill(0::double precision, array[p_n_candidates]);
  r      double precision[] := array_fill(0::double precision, array[p_n_scorers]);
  c_sum  double precision[];
  c_cnt  integer[];
  r_sum  double precision[];
  r_cnt  integer[];
  m      integer := cardinality(p_score);
  it     integer;
  k      integer;
  i      integer;
  rmean  double precision;
  lambda constant double precision := 1.0; -- scorer-effect shrinkage
  iters  constant integer          := 100;
begin
  select avg(x) into mu from unnest(p_score) x;

  for it in 1..iters loop
    -- Candidate effects: mean residual after removing μ and the scorer effect.
    c_sum := array_fill(0::double precision, array[p_n_candidates]);
    c_cnt := array_fill(0, array[p_n_candidates]);
    for k in 1..m loop
      c_sum[p_candidate[k]] := c_sum[p_candidate[k]] + (p_score[k] - mu - r[p_scorer[k]]);
      c_cnt[p_candidate[k]] := c_cnt[p_candidate[k]] + 1;
    end loop;
    for i in 1..p_n_candidates loop
      if c_cnt[i] > 0 then
        c[i] := c_sum[i] / c_cnt[i];
      end if;
    end loop;

    -- Scorer effects: ridge-regularized mean residual after μ and candidate.
    r_sum := array_fill(0::double precision, array[p_n_scorers]);
    r_cnt := array_fill(0, array[p_n_scorers]);
    for k in 1..m loop
      r_sum[p_scorer[k]] := r_sum[p_scorer[k]] + (p_score[k] - mu - c[p_candidate[k]]);
      r_cnt[p_scorer[k]] := r_cnt[p_scorer[k]] + 1;
    end loop;
    for i in 1..p_n_scorers loop
      r[i] := r_sum[i] / (r_cnt[i] + lambda);
    end loop;

    -- Anchor: scorer effects sum to zero, keeping μ + candidate on-scale.
    select avg(x) into rmean from unnest(r) x;
    for i in 1..p_n_scorers loop
      r[i] := r[i] - rmean;
    end loop;
  end loop;

  for i in 1..p_n_candidates loop
    c[i] := mu + c[i];
  end loop;
  return c;
end;
$$;

revoke all on function fit_candidate_scores(integer[], integer[], double precision[], integer, integer)
  from public, anon, authenticated, service_role;

create or replace function application_scores_adjusted(p_cycle uuid, p_stage stage)
returns table (
  application_id uuid,
  raw_mean       numeric,
  adjusted_mean  numeric,
  adjustment     numeric,
  n_reviews      integer
)
language plpgsql stable security definer set search_path = public as $$
declare
  v_app_ids uuid[];
  v_rev_ids uuid[];
  v_oa      integer[];          -- observation -> candidate index
  v_or      integer[];          -- observation -> reviewer index
  v_ov      double precision[]; -- observation -> score
  n         integer;            -- candidates
  nr        integer;            -- reviewers
  v_fit     double precision[]; -- fitted score per candidate
begin

  select array_agg(distinct rs.application_id order by rs.application_id)
    into v_app_ids
  from review_scores rs
  where rs.cycle_id = p_cycle and rs.stage = p_stage
    and rs.submitted_at is not null and rs.is_complete
    and rs.overall_score is not null;

  n := coalesce(array_length(v_app_ids, 1), 0);
  if n = 0 then
    return;
  end if;

  select array_agg(distinct rs.reviewer_id order by rs.reviewer_id)
    into v_rev_ids
  from review_scores rs
  where rs.cycle_id = p_cycle and rs.stage = p_stage
    and rs.submitted_at is not null and rs.is_complete
    and rs.overall_score is not null;
  nr := coalesce(array_length(v_rev_ids, 1), 0);

  -- Resolve every observation to (candidate index, reviewer index, value) once.
  select
    array_agg(array_position(v_app_ids, rs.application_id)),
    array_agg(array_position(v_rev_ids, rs.reviewer_id)),
    array_agg(rs.overall_score::double precision)
    into v_oa, v_or, v_ov
  from review_scores rs
  where rs.cycle_id = p_cycle and rs.stage = p_stage
    and rs.submitted_at is not null and rs.is_complete
    and rs.overall_score is not null;

  v_fit := fit_candidate_scores(v_oa, v_or, v_ov, n, nr);

  -- Subquery columns are aliased to non-OUT names (mean_val/cnt) so plpgsql
  -- never confuses them with the RETURNS TABLE output columns. The adjusted
  -- mean is clamped to the 1-5 scale every score is given on.
  return query
  select
    v_app_ids[gs.idx],
    agg.mean_val,
    round(greatest(1.0, least(5.0, v_fit[gs.idx]))::numeric, 4),
    round((greatest(1.0, least(5.0, v_fit[gs.idx])) - agg.mean_val)::numeric, 4),
    agg.cnt
  from generate_series(1, n) as gs(idx)
  cross join lateral (
    select
      avg(rs.overall_score)::numeric as mean_val,
      count(*)::integer              as cnt
    from review_scores rs
    where rs.cycle_id = p_cycle and rs.stage = p_stage
      and rs.submitted_at is not null and rs.is_complete
      and rs.overall_score is not null
      and rs.application_id = v_app_ids[gs.idx]
  ) agg;
end;
$$;

revoke all on function application_scores_adjusted(uuid, stage) from public, anon, authenticated;
grant execute on function application_scores_adjusted(uuid, stage) to service_role;

-- ---------------------------------------------------------------------------
-- Reviewer progress
-- ---------------------------------------------------------------------------

-- Per-reviewer progress for the resume round, the one round whose work is
-- handed out as countable assignments: comparisons assigned, submitted, and
-- still open per reviewer. (Later rounds had reviewer_progress(), counted from
-- review_assignments; it was dropped in 20260915000200 because group claims and
-- the final round's everyone-grades-everyone queue don't live there.)
-- A row in pairwise_comparisons is an assignment (assigned_at) that becomes a
-- submission once submitted_at is set. No mean score — none exists this round.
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
  group by u.id, u.full_name, u.email, u.role
  order by u.full_name;
$$;

revoke all on function pairwise_reviewer_progress(uuid, applicant_pool) from public, anon, authenticated;
grant execute on function pairwise_reviewer_progress(uuid, applicant_pool) to service_role;

-- The admin home's three counts for the resume round, over the people still
-- waiting on a decision in it: how many have been judged in at least one
-- submitted comparison, how many are in no comparison at all, and how many of
-- the cycle's comparisons are not submitted yet.
create or replace function resume_round_counts(p_cycle uuid)
returns table (reviewed integer, unassigned integer, drafts integer)
language sql stable security definer set search_path = public as $$
  with compared as (
    select side.application_id,
           bool_or(c.submitted_at is not null and c.winner_application_id is not null) as judged
      from pairwise_comparisons c
     cross join lateral (values (c.application_a_id), (c.application_b_id)) side(application_id)
     where c.cycle_id = p_cycle
     group by side.application_id
  )
  select (count(*) filter (where compared.judged))::integer,
         (count(*) filter (where compared.application_id is null))::integer,
         (select count(*) from pairwise_comparisons c where c.cycle_id = p_cycle and c.submitted_at is null)::integer
    from applications a
    left join compared on compared.application_id = a.id
   where a.cycle_id = p_cycle
     and a.stage = 'application'
     and a.status not in ('withdrawn', 'accepted', 'rejected');
$$;

revoke all on function resume_round_counts(uuid) from public, anon, authenticated;
grant execute on function resume_round_counts(uuid) to service_role;

-- Collision-safe apply for the reviewer-load rebalance. Applies a plan of
-- {id, reviewer_id} moves in one round trip (no Worker subrequest cap, no
-- PostgREST 1000-row read cap), atomically, skipping any move that would violate
-- `unique (reviewer_id, application_a_id, application_b_id)` — an existing row or
-- one moved earlier in the same call — rather than failing the whole batch.
-- SECURITY INVOKER: runs under the caller's RLS, so pairwise_admin_write gates
-- who may actually move another reviewer's comparison. Returns rows moved.
create or replace function rebalance_pairwise_comparisons(p_moves jsonb)
returns integer
language plpgsql
security invoker
as $$
declare
  moved integer := 0;
  m record;
begin
  for m in
    select (e->>'id')::uuid as id, (e->>'reviewer_id')::uuid as reviewer_id
    from jsonb_array_elements(coalesce(p_moves, '[]'::jsonb)) e
  loop
    update pairwise_comparisons c
      set reviewer_id = m.reviewer_id
    where c.id = m.id
      and c.submitted_at is null
      and c.reviewer_id <> m.reviewer_id
      and not exists (
        select 1
        from pairwise_comparisons x
        where x.reviewer_id = m.reviewer_id
          and x.application_a_id = c.application_a_id
          and x.application_b_id = c.application_b_id
          and x.id <> c.id
      );
    if found then
      moved := moved + 1;
    end if;
  end loop;
  return moved;
end;
$$;

grant execute on function rebalance_pairwise_comparisons(jsonb) to service_role;

-- Prune and reviewer reassignment run here rather than in the Worker, which
-- paged every comparison in the cycle and passed the free plan's subrequest cap
-- on large cycles. See migration 20260911170000.
-- Remove open comparisons beyond the target coverage. A comparison goes only
-- when BOTH of its candidates would still have more than p_target comparisons,
-- so no candidate drops below the target, and never once submitted. Returns
-- the number removed.
create or replace function prune_pairwise_comparisons(p_cycle uuid, p_target integer)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_cov    integer[] := '{}';  -- running coverage, by candidate index
  v_ids    uuid[]    := '{}';
  r        record;
  v_pruned integer;
begin
  if p_target is null or p_target < 1 then
    raise exception 'target coverage must be at least 1' using errcode = '22023';
  end if;

  -- Lock the open comparisons first, so none is submitted mid-run.
  perform 1 from pairwise_comparisons
   where cycle_id = p_cycle and submitted_at is null
     for update;

  -- One statement, one snapshot: every open comparison in order, with each of
  -- its candidates' index and starting coverage (every comparison, submitted or
  -- not, that the candidate is in). The greedy pass then runs in memory — two
  -- array reads and at most two writes per row, no query per row.
  for r in
    with occurrences as (
      select application_a_id as app from pairwise_comparisons where cycle_id = p_cycle
      union all
      select application_b_id from pairwise_comparisons where cycle_id = p_cycle
    ),
    coverage as (
      select app, count(*)::integer as n, (row_number() over (order by app))::integer as idx
        from occurrences
       group by app
    )
    select c.id, ca.idx as a_idx, ca.n as a_n, cb.idx as b_idx, cb.n as b_n
      from pairwise_comparisons c
      join coverage ca on ca.app = c.application_a_id
      join coverage cb on cb.app = c.application_b_id
     where c.cycle_id = p_cycle and c.submitted_at is null
     order by c.assigned_at, c.id
  loop
    if v_cov[r.a_idx] is null then v_cov[r.a_idx] := r.a_n; end if;
    if v_cov[r.b_idx] is null then v_cov[r.b_idx] := r.b_n; end if;

    if v_cov[r.a_idx] > p_target and v_cov[r.b_idx] > p_target then
      v_ids := v_ids || r.id;
      v_cov[r.a_idx] := v_cov[r.a_idx] - 1;
      v_cov[r.b_idx] := v_cov[r.b_idx] - 1;
    end if;
  end loop;

  delete from pairwise_comparisons where id = any(v_ids) and submitted_at is null;
  get diagnostics v_pruned = row_count;
  return v_pruned;
end;
$$;

revoke all on function prune_pairwise_comparisons(uuid, integer) from public, anon, authenticated;
grant execute on function prune_pairwise_comparisons(uuid, integer) to service_role;

-- Hand each open comparison of p_from to the target holding the fewest
-- comparisons in the cycle who doesn't already hold that pair; ties go to the
-- earlier target in p_targets. Submitted comparisons stay put. Returns
-- {moved, total_open}.
create or replace function reassign_pairwise_reviewer(p_cycle uuid, p_from uuid, p_targets uuid[])
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  r       record;
  v_to    uuid;
  v_moved integer := 0;
  v_open  integer := 0;
begin
  for r in
    select id, application_a_id, application_b_id
      from pairwise_comparisons
     where cycle_id = p_cycle and reviewer_id = p_from and submitted_at is null
     order by assigned_at, id
       for update
  loop
    v_open := v_open + 1;

    select t.reviewer into v_to
      from unnest(p_targets) with ordinality as t(reviewer, ord)
     where not exists (
             select 1 from pairwise_comparisons held
              where held.cycle_id = p_cycle
                and held.reviewer_id = t.reviewer
                and held.application_a_id = r.application_a_id
                and held.application_b_id = r.application_b_id
           )
     order by (select count(*) from pairwise_comparisons load
                where load.cycle_id = p_cycle and load.reviewer_id = t.reviewer),
              t.ord
     limit 1;

    if v_to is not null then
      update pairwise_comparisons set reviewer_id = v_to
       where id = r.id and submitted_at is null;
      if found then
        v_moved := v_moved + 1;
      end if;
    end if;
  end loop;

  return jsonb_build_object('moved', v_moved, 'total_open', v_open);
end;
$$;

revoke all on function reassign_pairwise_reviewer(uuid, uuid, uuid[]) from public, anon, authenticated;
grant execute on function reassign_pairwise_reviewer(uuid, uuid, uuid[]) to service_role;

-- Everything the admin pairwise tools plan from, as one JSON value the Worker
-- passes through unparsed (migration 20260912120000).
create or replace function pairwise_admin_snapshot(p_cycle uuid)
returns json
language plpgsql
stable
security invoker
set search_path = public
as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'pairwise_admin_snapshot is callable only by the service role' using errcode = '42501';
  end if;

  return json_build_object(
    'comparisons', json_build_object(
      'columns', json_build_array('id', 'pool', 'reviewer_id', 'application_a_id', 'application_b_id', 'submitted_at'),
      'rows', coalesce((
        select json_agg(json_build_array(
                 c.id, c.pool, c.reviewer_id, c.application_a_id, c.application_b_id, c.submitted_at
               ) order by c.id)
        from pairwise_comparisons c
        where c.cycle_id = p_cycle
      ), '[]'::json)
    ),
    'applications', json_build_object(
      'columns', json_build_array('id', 'pool', 'cohort', 'standing', 'grad_year', 'stage', 'status'),
      'rows', coalesce((
        select json_agg(json_build_array(
                 a.id, a.pool, a.cohort, a.standing, a.grad_year, a.stage, a.status
               ) order by a.id)
        from applications a
        where a.cycle_id = p_cycle
      ), '[]'::json)
    ),
    'reviewers', json_build_object(
      'columns', json_build_array('id', 'full_name', 'email', 'role', 'is_active'),
      'rows', coalesce((
        select json_agg(json_build_array(
                 u.id, u.full_name, u.email, u.role, u.is_active
               ) order by u.id)
        from users u
        where u.role in ('admin', 'member')
      ), '[]'::json)
    )
  );
end;
$$;

revoke all on function pairwise_admin_snapshot(uuid) from public, anon, authenticated;
grant execute on function pairwise_admin_snapshot(uuid) to service_role;

comment on function pairwise_admin_snapshot(uuid) is
  'Comparisons, applications and staff for the admin pairwise tools, as one JSON value. Service role only.';


-- ---------------------------------------------------------------------------
-- Funnel
-- ---------------------------------------------------------------------------

-- Maps a review/event stage onto the cohort stage it belongs to. Final Round
-- reviews attach to the `group_showcase` cohort; every other stage is itself.
create or replace function cohort_stage(s stage) returns stage
language sql immutable as $$
  select case when s = 'final_round' then 'group_showcase'::stage else s end;
$$;


-- ---------------------------------------------------------------------------
-- A new cycle inherits the rubric automatically
-- ---------------------------------------------------------------------------

-- A trigger rather than a call inside create_cycle(): a cycle inserted any other
-- way — the SQL editor, a future import, a fixture — would otherwise have no
-- categories, and every review in it would count as incomplete forever.


create or replace function seed_round_config() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  source uuid;
begin
  select c.id into source
  from cycles c
  where c.id <> new.id
    and exists (select 1 from round_categories rc where rc.cycle_id = c.id)
  order by c.year desc, c.created_at desc
  limit 1;

  if source is null then
    -- First cycle ever: no sibling to copy from, so lay down the canonical
    -- defaults directly. (Previously this returned early and trusted an
    -- apply-time seed that matched zero rows on a fresh database.)
    perform seed_default_round_config(new.id);
    return new;
  end if;

  -- Copy the sibling cycle's config inline. This runs for every insert path
  -- the comment above promises to serve — the Worker, the SQL editor, an
  -- import, a test fixture — so it checks nothing about the caller.
  insert into round_categories (cycle_id, stage, key, label, position)
  select new.id, stage, key, label, position
  from round_categories where cycle_id = source
  on conflict do nothing;

  insert into rubric_bands (cycle_id, stage, category_key, score, title, detail)
  select new.id, stage, category_key, score, title, detail
  from rubric_bands where cycle_id = source
  on conflict do nothing;

  return new;
end;
$$;

drop trigger if exists cycles_seed_round_config on cycles;
create trigger cycles_seed_round_config
  after insert on cycles
  for each row execute function seed_round_config();


-- ---------------------------------------------------------------------------
-- Fix: NULL category_key defeated the unique constraint
-- ---------------------------------------------------------------------------

-- `unique (cycle_id, stage, category_key, score)` does not constrain rows whose
-- category_key is NULL, because NULL is never equal to NULL. Every round-wide
-- band therefore re-inserted on each run despite `on conflict do nothing`, and
-- the grading screen would have shown the same rubric line five times over.
--
-- An expression index over coalesce(category_key, '') gives NULL a value to
-- collide on.


delete from rubric_bands b
using rubric_bands keep
where b.ctid > keep.ctid
  and b.cycle_id = keep.cycle_id
  and b.stage    = keep.stage
  and b.score    = keep.score
  and b.category_key is not distinct from keep.category_key;

alter table rubric_bands
  drop constraint if exists rubric_bands_cycle_id_stage_category_key_score_key;

create unique index if not exists rubric_bands_unique_idx
  on rubric_bands (cycle_id, stage, coalesce(category_key, ''), score);


-- ---------------------------------------------------------------------------
-- Deliberation votes
-- ---------------------------------------------------------------------------

-- Member deliberation votes are kept separate from interview rubric reviews so a
-- reviewer who both graded a round and votes in deliberation never overwrites
-- their own rubric review. One Yes/No vote per candidate, voter, and stage;
-- `score` holds votes from the 1–5 scale used before #198.
create table if not exists deliberation_votes (
  id             uuid primary key default gen_random_uuid(),
  cycle_id       uuid not null references cycles(id) on delete cascade,
  application_id uuid not null references applications(id) on delete cascade,
  user_id        uuid not null references users(id) on delete restrict,
  stage          stage not null,
  score          integer check (score between 1 and 5),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  vote           text constraint deliberation_votes_vote_check check (vote in ('yes', 'no')),
  unique (application_id, user_id, stage)
);

comment on column deliberation_votes.vote is
  'yes or no; null when the voter removed their vote, or only voted on the old 1-5 scale (#198).';
comment on column deliberation_votes.score is
  'History: votes on the 1-5 scale used before #198. No longer written or counted.';

create index if not exists deliberation_votes_app_stage_idx on deliberation_votes (application_id, stage);
create index if not exists deliberation_votes_cycle_stage_idx on deliberation_votes (cycle_id, stage);
create index if not exists deliberation_votes_user_idx on deliberation_votes (user_id);

alter table deliberation_votes enable row level security;


-- Members vote only during 'deliberation', admins any time: the Worker's rule
-- (server/src/data/deliberation.ts castVote). The phase trigger is gone (3d).

-- Admin flags on a candidate during one round's deliberation (#165). Bare: a
-- row means flagged, clearing deletes it. Only the Worker reads or writes it
-- (server/src/data/deliberation.ts setFlag); every change is an
-- application_events row.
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

-- Which rounds' decisions each candidate has been emailed about, so an email for
-- one round doesn't count as the next one's. The Final Round's decision moves
-- people on to 'decision', so all three last stages share the group_showcase row.
-- Written only by the Worker (server/src/data/deliberation.ts recordNotified).
create table if not exists application_notifications (
  application_id uuid not null references applications(id) on delete cascade,
  stage          stage not null check (stage in ('application', 'coffee_chat', 'group_showcase')),
  sent_at        timestamptz not null default now(),
  sent_by        uuid references users(id) on delete set null,
  -- What the latest email said, so a corrected decision is emailed again. Null
  -- when that isn't known, which still counts as notified.
  decision       text check (decision in ('advancing', 'rejected')),
  primary key (application_id, stage)
);

create index if not exists application_notifications_sent_by_idx on application_notifications (sent_by);

revoke all on table application_notifications from public, anon, authenticated;
alter table application_notifications enable row level security;

comment on table application_notifications is
  'One row per candidate and round whose decision email has gone out; sent_at is the latest. Written only by the Worker.';

-- Likely duplicates are worked out on read; only an admin's "not a duplicate" is kept.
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

-- Yes and No votes per candidate for one round (#198). Candidates with no
-- votes have no row.
create or replace function deliberation_vote_tally(p_cycle uuid, p_stage stage)
returns table (application_id uuid, yes_votes integer, no_votes integer)
language sql stable security definer set search_path = public as $$
  select dv.application_id,
         (count(*) filter (where dv.vote = 'yes'))::integer,
         (count(*) filter (where dv.vote = 'no'))::integer
    from deliberation_votes dv
   where dv.cycle_id = p_cycle and dv.stage = p_stage and dv.vote is not null
   group by dv.application_id;
$$;

revoke all on function deliberation_vote_tally(uuid, stage) from public, anon, authenticated;
grant execute on function deliberation_vote_tally(uuid, stage) to service_role;

-- ---------------------------------------------------------------------------
-- Deliberation High-Performance RPC & Batch Mutations
-- ---------------------------------------------------------------------------

create or replace function get_stage_deliberation_data(
  p_cycle uuid,
  p_stage stage
)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_cohort_stage  stage;
  v_result        jsonb;
begin
  -- Collapse final_round into group_showcase cohort gate
  v_cohort_stage := case when p_stage = 'final_round' then 'group_showcase'::stage else p_stage end;

  with app_list as (
    select
      a.id,
      a.applicant_id,
      a.full_name,
      a.first_name,
      a.middle_name,
      a.last_name,
      a.email,
      a.phone,
      a.grad_year,
      a.standing,
      a.cohort,
      a.pool,
      a.majors as major,
      a.majors,
      a.minor,
      a.gpa,
      a.gpa_type,
      a.hear_about,
      a.stage,
      a.status,
      a.submitted_at,
      a.decision_notified_at
    from applications a
    where a.cycle_id = p_cycle
      and a.status <> 'withdrawn'
      and (
        (v_cohort_stage = 'application' and a.stage in ('application', 'coffee_chat', 'group_showcase', 'decision')) or
        (v_cohort_stage = 'coffee_chat' and a.stage in ('coffee_chat', 'group_showcase', 'decision')) or
        (v_cohort_stage = 'group_showcase' and a.stage in ('group_showcase', 'decision')) or
        (v_cohort_stage = 'decision' and a.stage = 'decision')
      )
  ),
  app_scores_agg as (
    select
      s.application_id,
      case
        when v_cohort_stage = 'group_showcase' then
          avg(s.mean_score) filter (where s.stage in ('group_showcase', 'final_round') and s.mean_score is not null)
        else
          avg(s.mean_score) filter (where s.stage = v_cohort_stage and s.mean_score is not null)
      end as mean_score,
      case
        when v_cohort_stage = 'group_showcase' then
          min(s.low_score) filter (where s.stage in ('group_showcase', 'final_round') and s.low_score is not null)
        else
          min(s.low_score) filter (where s.stage = v_cohort_stage and s.low_score is not null)
      end as low_score,
      case
        when v_cohort_stage = 'group_showcase' then
          max(s.high_score) filter (where s.stage in ('group_showcase', 'final_round') and s.high_score is not null)
        else
          max(s.high_score) filter (where s.stage = v_cohort_stage and s.high_score is not null)
      end as high_score,
      case
        when v_cohort_stage = 'group_showcase' then
          coalesce(sum(s.complete_reviews) filter (where s.stage in ('group_showcase', 'final_round')), 0)::integer
        else
          coalesce(sum(s.complete_reviews) filter (where s.stage = v_cohort_stage), 0)::integer
      end as complete_reviews
    from application_scores s
    where s.cycle_id = p_cycle
    group by s.application_id
  ),
  app_rankings as (
    select
      ar.application_id,
      -- Mirrors application_rankings()'s actual return columns, which are also
      -- exactly the client's RankingRow. It has no full_name/standing (those
      -- come from the application object beside this one) and its spread column
      -- is `uncertainty`, not `variance`.
      jsonb_build_object(
        'application_id', ar.application_id,
        'pool', ar.pool,
        'rank', ar.rank,
        'score', ar.score,
        'wins', ar.wins,
        'losses', ar.losses,
        'comparison_count', ar.comparison_count,
        'uncertainty', ar.uncertainty
      ) as ranking
    -- Only the resume round is ranked by them, and they are slow to work out,
    -- so in later rounds the function is never run and every ranking is null.
    from application_rankings(p_cycle) ar
    where v_cohort_stage = 'application'
      and ar.application_id in (select id from app_list)
  )
  select jsonb_build_object(
    'stage', v_cohort_stage,
    'cycleId', p_cycle,
    'candidates', coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'application', jsonb_build_object(
              'id', a.id,
              'applicant_id', a.applicant_id,
              'full_name', a.full_name,
              'first_name', a.first_name,
              'middle_name', a.middle_name,
              'last_name', a.last_name,
              'email', a.email,
              'phone', a.phone,
              'grad_year', a.grad_year,
              'standing', a.standing,
              'cohort', a.cohort,
              'pool', a.pool,
              'major', a.major,
              'majors', a.majors,
              'minor', a.minor,
              'gpa', a.gpa,
              'gpa_type', a.gpa_type,
              'hear_about', a.hear_about,
              'stage', a.stage,
              'status', a.status,
              'submitted_at', a.submitted_at,
              'decision_notified_at', a.decision_notified_at
            ),
            'ranking', rnk.ranking,
            'meanScore', sco.mean_score,
            'lowScore', sco.low_score,
            'highScore', sco.high_score,
            'reviewsCount', coalesce(sco.complete_reviews, 0)
          ) order by
            case
              when v_cohort_stage = 'application' then (rnk.ranking->>'score')::numeric
              else sco.mean_score
            end desc nulls last,
            a.full_name asc
        )
        from app_list a
        left join app_scores_agg sco on sco.application_id = a.id
        left join app_rankings rnk   on rnk.application_id = a.id
      ),
      '[]'::jsonb
    )
  ) into v_result;

  return v_result;
end;
$$;

revoke all on function get_stage_deliberation_data(uuid, stage) from public, anon, authenticated;
grant execute on function get_stage_deliberation_data(uuid, stage) to service_role;

-- Returns the heavy, one-candidate-at-a-time payload: reviewer feedback, essay
-- responses, and raw resume storage paths. Storage signed URLs are minted
-- client-side, so paths are returned verbatim here.
create or replace function get_candidate_deliberation_detail(
  p_app uuid
)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_result jsonb;
begin
  select jsonb_build_object(
    'reviews', coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'id', r.id,
            'application_id', r.application_id,
            'reviewer_id', r.reviewer_id,
            'reviewer_name', u.full_name,
            'stage', r.stage,
            'scores', r.scores,
            'note_fields', r.note_fields,
            'submitted_at', r.submitted_at
          ) order by r.submitted_at desc nulls last
        )
        from reviews r
        join users u on u.id = r.reviewer_id
        where r.application_id = p_app
      ),
      '[]'::jsonb
    ),
    'responses', coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'prompt_id', q.id,
            'prompt', q.prompt,
            'answer', ar.answer
          ) order by q.position
        )
        from application_responses ar
        join questions q on q.id = ar.question_id
        where ar.application_id = p_app
      ),
      '[]'::jsonb
    ),
    'resumePath', (
      select max(case when d.kind = 'resume' then d.storage_path end)
      from documents d
      where d.application_id = p_app
    ),
    'nameBlockedResumePath', (
      select max(case when d.kind = 'name_blocked_resume' then d.storage_path end)
      from documents d
      where d.application_id = p_app
    )
  ) into v_result;

  return v_result;
end;
$$;

revoke all on function get_candidate_deliberation_detail(uuid) from public, anon, authenticated;
grant execute on function get_candidate_deliberation_detail(uuid) to service_role;


-- The three candidate-transition RPCs share one core (migration 055), which
-- also records who made each change in application_events. The actor is a
-- parameter (migration 20260911180000): under the Worker's service key
-- auth.uid() is empty, and every advance and decision would lose its actor.
--
-- Internal, and revoked from every client role — including the service role —
-- so it is reachable only through the *_for_actor entry points below: the
-- Worker, service key only, after checking the actor is an admin.
--
-- `p_target_stage` null means "leave each row where it is", which is what
-- batch_set_candidate_status_for_actor needs: a decided candidate sitting at
-- group_showcase moves to 'decision', everyone else stays put. A non-null target
-- is applied to every row, mapped through cohort_stage() so that 'final_round'
-- lands on the 'group_showcase' cohort.
--
-- `p_round` is the round being decided. Someone already moved past it is put
-- back in it first, so changing an advance to a rejection cuts them in the round
-- the admin is deciding and not in the one after.
--
-- Three kinds of row are left alone, and so left out of the returned count:
-- one no longer in `p_from_stage`, when that is given, because someone else
-- has already moved it; one that is not as the admin's screen showed it, when
-- `p_seen` is given ({"<id>": "<stage>/<status>"}); and a withdrawn one, unless
-- `p_restore_withdrawn`.
create or replace function apply_candidate_transition(
  p_app_ids           uuid[],
  p_target_stage      stage,
  p_status            application_status,
  p_note              text,
  p_actor             uuid,
  p_from_stage        stage,
  p_restore_withdrawn boolean,
  p_seen              jsonb,
  p_round             stage
)
returns integer
-- INVOKER: reached through the definer entry points it runs as the table owner;
-- called directly by a client it runs with that client's own rights.
language plpgsql security invoker set search_path = public as $$
declare
  v_actor   uuid    := p_actor;
  v_target  stage   := cohort_stage(p_target_stage);
  v_from    stage   := cohort_stage(p_from_stage);
  v_round   stage   := cohort_stage(p_round);
  v_decided boolean := p_status in ('accepted', 'rejected');
  v_count   integer;
begin
  if p_app_ids is null or array_length(p_app_ids, 1) is null then
    return 0;
  end if;

  -- `prev` locks each row before reading it, so when two admins act at once the
  -- second waits, then sees what the first one did. Read from the statement's
  -- snapshot instead, it would check, and record, the round from before that.
  -- It carries the old stage/status into application_events, while `a.*` in
  -- RETURNING carries the new. The order stops overlapping batches deadlocking.
  with prev as (
    select id, stage, status, least(stage, v_round) as decided_in
    from applications
    where id = any(p_app_ids)
      and (v_from is null or stage = v_from)
      and (status <> 'withdrawn' or p_status = 'withdrawn' or p_restore_withdrawn)
      and (p_seen is null
           or p_seen ->> id::text = stage::text || '/' || status::text
           or (status = 'withdrawn' and p_restore_withdrawn))
    order by id
    for update
  ),
  moved as (
    update applications a
    set stage = case
                  when v_target is not null                             then v_target
                  when v_decided and prev.decided_in = 'group_showcase' then 'decision'::stage
                  when v_decided                                        then prev.decided_in
                  else prev.stage
                end,
        status     = p_status,
        updated_at = now()
    from prev
    where prev.id = a.id
    returning a.id        as application_id,
              prev.stage  as from_stage,
              prev.status as from_status,
              a.stage     as to_stage,
              a.status    as to_status
  )
  insert into application_events (
    application_id, actor_id, from_stage, to_stage, from_status, to_status, note
  )
  select application_id, v_actor, from_stage, to_stage, from_status, to_status, p_note
  from moved;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function apply_candidate_transition(uuid[], stage, application_status, text, uuid, stage, boolean, jsonb, stage)
  from public, anon, authenticated, service_role;

comment on function apply_candidate_transition(uuid[], stage, application_status, text, uuid, stage, boolean, jsonb, stage) is
  'Internal core shared by the candidate-transition entry points; records p_actor in application_events. Not granted to any client role.';


-- Moves only the candidates still in p_from_stage, the round the admin was
-- looking at, and returns how many that was. Null moves them from any round.
create or replace function batch_advance_candidates_for_actor(
  p_app_ids      uuid[],
  p_target_stage stage,
  p_actor        uuid,
  p_from_stage   stage default null,
  p_seen         jsonb default null
)
returns integer
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'batch_advance_candidates_for_actor is callable only by the service role' using errcode = '42501';
  end if;

  return apply_candidate_transition(
    p_app_ids,
    p_target_stage,
    'in_progress',
    'Deliberation RPC: batch advanced to ' || cohort_stage(p_target_stage)::text,
    p_actor,
    p_from_stage,
    false,
    p_seen,
    null
  );
end;
$$;

revoke all on function batch_advance_candidates_for_actor(uuid[], stage, uuid, stage, jsonb) from public, anon, authenticated;
grant execute on function batch_advance_candidates_for_actor(uuid[], stage, uuid, stage, jsonb) to service_role;


create or replace function batch_set_candidate_status_for_actor(
  p_app_ids uuid[],
  p_status  application_status,
  p_note    text,
  p_actor   uuid,
  p_seen    jsonb default null,
  p_round   stage default null
)
returns integer
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'batch_set_candidate_status_for_actor is callable only by the service role' using errcode = '42501';
  end if;

  return apply_candidate_transition(
    p_app_ids,
    null,
    p_status,
    coalesce(p_note, 'Deliberation RPC: status set to ' || p_status::text),
    p_actor,
    null,
    false,
    p_seen,
    p_round
  );
end;
$$;

revoke all on function batch_set_candidate_status_for_actor(uuid[], application_status, text, uuid, jsonb, stage) from public, anon, authenticated;
grant execute on function batch_set_candidate_status_for_actor(uuid[], application_status, text, uuid, jsonb, stage) to service_role;


-- Keep one of a pair and withdraw the other, checked and done while holding both
-- rows, so of two admins settling a pair differently the second is refused.
-- Recording a dismissal waits on the same rows, through its foreign keys.
create or replace function keep_one_duplicate_for_actor(
  p_keep     uuid,
  p_withdraw uuid,
  p_actor    uuid
)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_keep     application_status;
  v_withdraw application_status;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'keep_one_duplicate_for_actor is callable only by the service role' using errcode = '42501';
  end if;

  perform 1 from applications where id in (p_keep, p_withdraw) order by id for update;
  select status into v_keep from applications where id = p_keep;
  select status into v_withdraw from applications where id = p_withdraw;

  if p_keep = p_withdraw or v_keep is null or v_withdraw is null then
    raise exception 'One of these applications no longer exists.' using errcode = 'PT409';
  end if;
  if v_keep = 'withdrawn' then
    raise exception 'The application you chose to keep has already been withdrawn, so nothing was changed.' using errcode = 'PT409';
  end if;
  if v_withdraw = 'withdrawn' then
    return;
  end if;
  if exists (
    select 1 from duplicate_dismissals
     where application_a_id = least(p_keep, p_withdraw) and application_b_id = greatest(p_keep, p_withdraw)
  ) then
    raise exception 'This pair has already been marked as different people, so nothing was changed.' using errcode = 'PT409';
  end if;
  if v_withdraw in ('accepted', 'rejected') then
    raise exception 'That application already has a decision, so it cannot be withdrawn as a duplicate.' using errcode = 'PT409';
  end if;

  perform apply_candidate_transition(
    array[p_withdraw], null, 'withdrawn',
    'Withdrawn by an admin as a duplicate of application ' || p_keep::text,
    p_actor, null, false, null, null);
end;
$$;

revoke all on function keep_one_duplicate_for_actor(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function keep_one_duplicate_for_actor(uuid, uuid, uuid) to service_role;


-- The one way back for a withdrawn candidate, and only once the admin has
-- confirmed it: without p_restore_withdrawn it is refused as PT409.
create or replace function reset_candidate_stage_status_for_actor(
  p_app_id            uuid,
  p_stage             stage,
  p_actor             uuid,
  p_restore_withdrawn boolean default false,
  p_seen              jsonb default null
)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'reset_candidate_stage_status_for_actor is callable only by the service role' using errcode = '42501';
  end if;

  if apply_candidate_transition(
    array[p_app_id],
    p_stage,
    'in_progress',
    'Deliberation RPC: reset to ' || cohort_stage(p_stage)::text || ' in_progress',
    p_actor,
    null,
    p_restore_withdrawn,
    p_seen,
    null
  ) > 0 then
    return true;
  end if;

  if exists (select 1 from applications where id = p_app_id and status = 'withdrawn') then
    raise exception 'This candidate has withdrawn.' using errcode = 'PT409';
  end if;

  -- The id matched no application, or one that is not as p_seen has it.
  return false;
end;
$$;

revoke all on function reset_candidate_stage_status_for_actor(uuid, stage, uuid, boolean, jsonb) from public, anon, authenticated;
grant execute on function reset_candidate_stage_status_for_actor(uuid, stage, uuid, boolean, jsonb) to service_role;

-- Foreign Key B-Tree Indexes (Performance & Integrity)
create index if not exists idx_pnm_group_hosts_member on pnm_group_hosts(member_id);
create index if not exists idx_round_attendance_checked_in_by on round_attendance(checked_in_by);
create index if not exists idx_application_events_actor on application_events(actor_id);
create index if not exists idx_pairwise_comparisons_winner on pairwise_comparisons(winner_application_id);
create index if not exists idx_application_responses_question on application_responses(question_id);

-- ---------------------------------------------------------------------------
-- Applicant account deletion
-- ---------------------------------------------------------------------------
-- Withdrawing and correcting contact details are the Worker's
-- (server/src/data/applications.ts); the database functions that read auth.uid()
-- for them were dropped in stage 3 (migration 20260914120000).

-- Account self-deletion for the Worker, which calls it with the service key
-- after establishing that the signed-in actor is this applicant. Service role
-- only — by grant and in the body, because it deletes whatever account it is
-- handed. See migration 20260911140000. Replaced delete_my_account(), which
-- read auth.uid() and was dropped in stage 3.
create or replace function delete_applicant_account(p_applicant uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_role  role;
  v_paths text[];
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'delete_applicant_account is callable only by the service role' using errcode = '42501';
  end if;

  select role into v_role from public.users where id = p_applicant;
  if not found then
    raise exception 'no such account' using errcode = 'P0002';
  end if;
  if v_role is distinct from 'applicant' then
    raise exception 'staff accounts cannot be self-deleted via applicant portal' using errcode = '42501';
  end if;

  -- The applicant's document paths, gathered before their rows cascade away;
  -- the Worker removes the bytes through the Storage API.
  select coalesce(array_agg(d.storage_path), '{}')
    into v_paths
    from documents d
    join applications a on a.id = d.application_id
   where a.applicant_id = p_applicant;

  -- Cascades to applications, responses, documents, ...
  delete from public.users where id = p_applicant;
  delete from auth.users where id = p_applicant;

  return jsonb_build_object(
    'ok', true,
    'deleted_user_id', p_applicant,
    'storage_paths', to_jsonb(v_paths)
  );
end;
$$;

revoke all on function delete_applicant_account(uuid) from public, anon, authenticated;
grant execute on function delete_applicant_account(uuid) to service_role;

create table if not exists email_templates (
  id uuid primary key default gen_random_uuid(),
  cycle_id uuid references cycles(id) on delete cascade,
  template_type text not null,
  subject text not null,
  html_body text not null,
  text_body text,
  updated_at timestamptz not null default now(),
  updated_by uuid references users(id),
  -- One template per type per cycle (migration 037). NULLs are distinct, so
  -- this does not cover global (cycle_id is null) templates; the partial index
  -- below does (migration 046).
  constraint email_templates_cycle_id_template_type_key unique (cycle_id, template_type)
);
create unique index if not exists email_templates_global_type_idx on email_templates (template_type) where cycle_id is null;

alter table email_templates enable row level security;


-- ---------------------------------------------------------------------------
-- Storage buckets
-- ---------------------------------------------------------------------------
--
-- Both buckets are private. The Worker decides who may read or write a file and
-- hands out signed URLs (server/src/data/documents.ts, avatars.ts); a signed
-- upload or download is checked against its token, not a policy. The
-- storage.objects policies that let browser sessions reach the files directly
-- were dropped in stage 4c.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'documents',
  'documents',
  false,
  10485760,
  array['application/pdf', 'image/png', 'image/jpeg', 'image/webp']
)
on conflict (id) do nothing;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'avatars',
  'avatars',
  false,
  5242880,
  array['image/png', 'image/jpeg', 'image/webp']
)
on conflict (id) do nothing;


-- ---------------------------------------------------------------------------
-- Function EXECUTE lockdown (stage 3b, migration 20260914130000)
-- ---------------------------------------------------------------------------
-- Keep this at the very end: it applies to every function defined above.
--
-- Only the Worker's service key calls the database's functions. EXECUTE is
-- taken from PUBLIC, anon and authenticated on every public function. (Stage 3b
-- spared the three RLS helpers; stage 4c dropped them with the policies.) The
-- service role keeps what it has; functions revoked from it on purpose stay
-- revoked.
-- Trigger functions lose EXECUTE too, which is safe: Postgres checks it when a
-- trigger is created, not when it fires.
--
-- New functions this role creates are not executable by PUBLIC, anon or
-- authenticated either. The PUBLIC default is global (Postgres can't revoke a
-- global default per schema); postgres only creates functions in public.
do $$
declare
  fn regprocedure;
begin
  for fn in
    select p.oid::regprocedure
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', fn);
  end loop;
end;
$$;

alter default privileges for role postgres revoke execute on functions from public;
alter default privileges for role postgres in schema public revoke execute on functions from anon, authenticated;


-- ---------------------------------------------------------------------------
-- Client write lockdown (stage 3d, migration 20260914150000)
-- ---------------------------------------------------------------------------
-- Keep this at the very end: it applies to every table defined above.
--
-- The browser has written no table since stage 2; every write goes through the
-- Worker with the service key. anon and authenticated lose every write
-- privilege on public tables, views and sequences (stage 4c then dropped the
-- RLS policies they could no longer reach).
-- Reads are unchanged until stage 4. New tables and sequences this role
-- creates start with no client write privileges either.
revoke insert, update, delete, truncate, references, trigger
  on all tables in schema public from anon, authenticated;
revoke usage, update on all sequences in schema public from anon, authenticated;

alter default privileges for role postgres in schema public
  revoke insert, update, delete, truncate, references, trigger on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke usage, update on sequences from anon, authenticated;


-- ---------------------------------------------------------------------------
-- Client read lockdown (stage 4a, migration 20260914170000)
-- ---------------------------------------------------------------------------
-- Keep this at the very end, after the write lockdown.
--
-- anon and authenticated lose SELECT on every public table, view and sequence,
-- and USAGE on schema public — revoked from PUBLIC too, since Postgres grants
-- it to PUBLIC by default and they would otherwise inherit it. Only the owner,
-- postgres and the Worker (service_role) keep USAGE. (supabase_auth_admin had it
-- for custom_access_token_hook, which was never registered as a hook; 4d.2
-- dropped both.)
revoke select on all tables in schema public from anon, authenticated;
revoke select on all sequences in schema public from anon, authenticated;

revoke usage on schema public from public, anon, authenticated;
grant usage on schema public to service_role;

alter default privileges for role postgres in schema public
  revoke select on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke select on sequences from anon, authenticated;
