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
create type application_status as enum ('in_progress', 'advanced', 'accepted', 'rejected', 'withdrawn');
create type applicant_pool    as enum ('freshman', 'sophomore_plus');
create type standing          as enum ('freshman', 'sophomore', 'junior', 'senior');
create type grade_cohort      as enum ('freshman', 'sophomore', 'junior_transfer', 'junior', 'senior');
create type gpa_type          as enum ('high_school', 'college');
create type hear_about        as enum ('friend', 'tbg_event', 'eaf', 'social_media', 'other');
create type season            as enum ('fall', 'winter', 'spring');

-- One row per file an applicant uploads. `name_blocked_resume` is the only
-- document a name-blind reviewer is ever allowed to fetch.
create type document_kind     as enum ('resume', 'name_blocked_resume', 'headshot');

-- Import state for a document whose bytes are fetched asynchronously (Google
-- Form uploads, pulled out of Drive by the doc-sync queue consumer). A row is
-- 'pending' from the moment the webhook records it until the bytes are in the
-- bucket. Anything written directly through the applicant portal is 'ready'
-- immediately.
create type document_sync_status as enum ('pending', 'ready', 'failed');

-- Self-reported, optional, and never joined into a reviewer-facing query.
create type gender            as enum ('woman', 'man', 'nonbinary', 'self_described', 'undisclosed');
create type race_ethnicity    as enum ('asian', 'black', 'hispanic_latino', 'mena', 'native_american', 'pacific_islander', 'white', 'undisclosed');
create type first_gen         as enum ('yes', 'no', 'undisclosed');
create type school            as enum ('letters_science', 'engineering', 'arts_architecture', 'music', 'theater_film', 'nursing', 'undisclosed');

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
  ucla_uid    varchar(9) unique check (ucla_uid ~ '^[0-9]{9}$'),
  role        role not null default 'applicant',
  -- Object name in the private `avatars` bucket; see update_own_avatar().
  avatar_path text,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index users_role_idx on users (role) where is_active;

create trigger users_updated_at before update on users
  for each row execute function set_updated_at();

-- Ensures non-admins cannot elevate user role or active status.
create or replace function protect_users_role() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if current_setting('ats.bypass_users_protect', true) = '1' then return new; end if;

  if (new.role is distinct from old.role or new.is_active is distinct from old.is_active) then
    if not current_role_is('admin') then
      raise exception 'only administrators can modify user roles or active status' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create trigger users_role_protection before update on users
  for each row execute function protect_users_role();

create or replace function protect_users_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if current_setting('ats.bypass_users_protect', true) = '1' then return new; end if;

  if not current_role_is('admin') then
    if new.role is distinct from 'applicant' then
      new.role := 'applicant';
    end if;
  end if;
  return new;
end;
$$;

create trigger users_insert_protection before insert on users
  for each row execute function protect_users_insert();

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

-- `current_stage` is the round the club as a whole is running, and it visits
-- every phase: application, coffee_chat, group_showcase, final_round, decision.
-- An applicant's own `stage` (on the application row) tracks the *cohort* they
-- are in, which collapses Group Showcase and Final Round into one gate -- see
-- the note on `applications.stage` and db/migrations/010.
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
  target_class_size     smallint not null check (target_class_size > 0),
  webhook_secret        text not null default encode(gen_random_bytes(16), 'hex'),
  field_config          jsonb not null default '{}'::jsonb,
  is_active             boolean not null default false,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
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
  is_required boolean not null default true,
  word_limit smallint,
  type       text not null default 'text' check (type in ('text', 'multiple_choice', 'checkbox', 'dropdown')),
  options    jsonb not null default '[]'::jsonb,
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
  gpa                 numeric(3,2) not null check (gpa >= 0 and gpa <= 4.30),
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

-- Ensures non-admins cannot modify application stage, status, pool, or cycle_id.
-- Fail-closed: a null principal is treated as most-restrictive (non-admin), so the
-- invariant holds for every RLS-subject writer including the impersonating backend
-- (see db/migrations/034). Admins (auth.uid() -> admin) still pass, and so does a
-- service-role request (see is_service_role) — so a service-role writer must not
-- send stage/status unless it means to change them.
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

create or replace function protect_application_stage_status() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- handle_new_user links a signup to its imported application (applicant_id)
  -- inside the signup transaction, under this flag (migration 036).
  if current_setting('ats.bypass_users_protect', true) = '1' then return new; end if;

  if not current_role_is('admin') then
    if (new.stage is distinct from old.stage) then
      raise exception 'only administrators can modify application stage' using errcode = '42501';
    end if;
    if (new.status is distinct from old.status) then
      raise exception 'only administrators can modify application status' using errcode = '42501';
    end if;
    if (new.pool is distinct from old.pool) then
      raise exception 'only administrators can modify application pool' using errcode = '42501';
    end if;
    if (new.cycle_id is distinct from old.cycle_id) then
      raise exception 'only administrators can modify application cycle_id' using errcode = '42501';
    end if;
    if (new.applicant_id is distinct from old.applicant_id) then
      raise exception 'only administrators can reassign applicant_id' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create trigger protect_application_stage_status_trg before update on applications
  for each row execute function protect_application_stage_status();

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

-- Name MUST sort AFTER protect_application_stage_status_trg
create trigger sync_application_cohort_pool_trg
  before insert or update on applications
  for each row execute function sync_application_cohort_pool();

-- Fail-closed (see protect_application_stage_status above): a null principal is
-- coerced to the default stage/status just like any non-admin writer.
create or replace function protect_application_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if current_setting('ats.bypass_users_protect', true) = '1' then return new; end if;

  if not current_role_is('admin') then
    if new.stage is distinct from 'application' then
      new.stage := 'application';
    end if;
    if new.status is distinct from 'in_progress' then
      new.status := 'in_progress';
    end if;
  end if;
  return new;
end;
$$;

create trigger protect_application_insert_trg before insert on applications
  for each row execute function protect_application_insert();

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
  -- external URL. documents_bucket_read joins this to storage.objects.name, so
  -- a row holding anything else is invisible to that policy. It is written at
  -- insert time even while sync_status is 'pending', so the policy is correct
  -- the moment the object appears.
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
  -- Drive file id for a Google Form upload; null for a direct portal upload.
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

-- Partial: the reconcile sweep only ever looks for rows that are not 'ready',
-- which is nearly none of them once a cycle settles.
create index documents_sync_pending_idx on documents (sync_status, uploaded_at)
  where sync_status <> 'ready';

-- Separate table on purpose. It is never joined into a reviewer-facing query,
-- and its RLS policy is admin-only — the guarantee the frontend makes in
-- forReviewer() has to be enforced here, not in the client.
create table demographics (
  application_id uuid primary key references applications(id) on delete cascade,
  gender         gender not null default 'undisclosed',
  race_ethnicity race_ethnicity[] not null default '{undisclosed}',
  first_gen      first_gen not null default 'undisclosed',
  school         school not null default 'undisclosed',
  submitted_at   timestamptz not null default now()
);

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

-- Reviews and pairwise comparisons may only be edited while the cycle is in the
-- right phase. Rubric reviews are open during 'grading' and 'deliberation';
-- pairwise comparisons only during 'grading'. Admins bypass the check.
create or replace function protect_review_phase() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_phase round_phase;
begin
  if current_role_is('admin') then return coalesce(new, old); end if;

  if tg_table_name = 'pairwise_comparisons' then
    select current_phase into v_phase
    from cycles
    where id = coalesce(new.cycle_id, old.cycle_id);

    if v_phase is distinct from 'grading' then
      raise exception 'pairwise comparisons can only be edited during the grading phase' using errcode = 'P0001';
    end if;

    return coalesce(new, old);
  end if;

  select current_phase into v_phase
  from cycles c
  join applications a on a.cycle_id = c.id
  where a.id = coalesce(new.application_id, old.application_id);

  if v_phase not in ('grading', 'deliberation') then
    raise exception 'reviews can only be edited during the grading or deliberation phases' using errcode = 'P0001';
  end if;

  return coalesce(new, old);
end;
$$;

create trigger protect_review_phase_trg
  before insert or update on reviews
  for each row execute function protect_review_phase();

create trigger protect_pairwise_phase_trg
  before insert or update on pairwise_comparisons
  for each row execute function protect_review_phase();

create or replace function protect_pairwise_immutable_fields()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not current_role_is('admin') then
    if (new.application_a_id is distinct from old.application_a_id or
        new.application_b_id is distinct from old.application_b_id or
        new.cycle_id is distinct from old.cycle_id or
        new.pool is distinct from old.pool or
        new.reviewer_id is distinct from old.reviewer_id) then
      raise exception 'cannot modify candidate pair assignments or reviewer' using errcode = '42501';
    end if;

    -- Reviewers may update their choice while grading is active, but cannot un-submit
    if old.submitted_at is not null and new.submitted_at is null then
      raise exception 'cannot un-submit a completed comparison' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create trigger trg_protect_pairwise_immutable
  before update on pairwise_comparisons
  for each row execute function protect_pairwise_immutable_fields();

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

-- p_size is the target group size (default 5). Each pool is partitioned into
-- balanced groups of size p_size ± 1 (G = max(1, round(N / p_size))), guaranteeing
-- pure Freshman and pure Sophomore+ groups without cross-pool mixing. Capacity is
-- stored per group so check_group_capacity() keeps enforcing whatever size the
-- group was drawn at.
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
  if not current_role_is('admin') then
    raise exception 'only admins can generate PNM groups';
  end if;

  select current_phase into v_phase from cycles where id = p_cycle;

  if v_phase is distinct from 'setup' then
    raise exception 'groups can only be generated during the setup phase' using errcode = 'P0001';
  end if;

  if p_stage not in ('coffee_chat', 'group_showcase') then
    raise exception 'PNM groups can only be generated for coffee_chat or group_showcase';
  end if;

  if p_size < 2 or p_size > 12 then
    raise exception 'group size must be between 2 and 12, got %', p_size;
  end if;

  if exists (select 1 from pnm_groups where cycle_id = p_cycle and stage = p_stage) then
    raise exception 'groups already exist for this cycle and stage';
  end if;

  label_prefix := case
    when p_stage = 'coffee_chat' then 'Coffee Chat Group '
    else 'Group Showcase Group '
  end;

  select coalesce(array_agg(id order by random()), '{}')
    into freshman_ids
  from applications
  where cycle_id = p_cycle
    and stage = p_stage
    and status <> 'withdrawn'
    and pool = 'freshman';

  select coalesce(array_agg(id order by random()), '{}')
    into sophomore_ids
  from applications
  where cycle_id = p_cycle
    and stage = p_stage
    and status <> 'withdrawn'
    and pool = 'sophomore_plus';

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
-- call. Two entry points:
--   claim_pnm_group_reviews(p_group)            the caller claims (auth.uid()) —
--                                               the pre-Worker path, kept until
--                                               the old Worker is retired
--   claim_pnm_group_for_actor(p_group, p_actor) the Worker, with the service key,
--                                               after checking the actor is staff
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

  select stage, cycle_id into group_stage, group_cycle
  from pnm_groups
  where id = p_group;

  if group_stage is null then
    raise exception 'group not found';
  end if;

  select current_phase into v_phase from cycles where id = group_cycle;

  if v_phase not in ('setup', 'grading') then
    raise exception 'groups can only be claimed during the setup or grading phases' using errcode = 'P0001';
  end if;

  -- Move the reviewer's active host presence to the new group for this round
  delete from pnm_group_hosts
  where member_id = p_member
    and group_id in (
      select id from pnm_groups
      where cycle_id = group_cycle
        and stage = group_stage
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

create or replace function claim_pnm_group_reviews(p_group uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not is_staff() then
    raise exception 'only staff can claim PNM groups';
  end if;
  return claim_pnm_group_core(p_group, auth.uid());
end;
$$;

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
-- pull newly-advanced candidates in, since generate_pnm_groups refuses to run
-- when groups already exist. Deleting the groups cascades their members and
-- hosts; the grading claims those hosts created (review_assignments for this
-- stage) are cleared too, so the reshuffle starts clean. Submitted grades live
-- in `reviews` and are left untouched.
create or replace function reset_pnm_groups(p_cycle uuid, p_stage stage)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  removed_n integer := 0;
begin
  if not current_role_is('admin') then
    raise exception 'only admins can reset PNM groups';
  end if;

  if p_stage not in ('coffee_chat', 'group_showcase') then
    raise exception 'PNM groups only exist for coffee_chat or group_showcase';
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

grant execute on function generate_pnm_groups(uuid, stage, integer) to authenticated;
grant execute on function claim_pnm_group_reviews(uuid) to authenticated;
grant execute on function reset_pnm_groups(uuid, stage) to authenticated;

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
-- application_events explicitly and no client role may call. Entry points, as
-- for claiming: move_pnm_group_member (caller = auth.uid(), admin check; kept
-- until the old Worker is retired) and move_pnm_group_member_for_actor (the
-- Worker, service key, after checking the actor is an admin).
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
  where id = p_application;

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

  select count(*) into v_filled from pnm_group_members where group_id = p_to_group;
  if v_filled >= v_to.capacity then
    raise exception '% is full (% of % seats taken)', v_to.label, v_filled, v_to.capacity
      using errcode = 'P0001';
  end if;

  if v_from is not null then
    delete from pnm_group_members
    where application_id = p_application and stage = v_to.stage;
  end if;

  insert into pnm_group_members (group_id, stage, application_id)
  values (p_to_group, v_to.stage, p_application);

  if v_from is not null then
    with removed as (
      delete from review_assignments ra
      where ra.application_id = p_application
        and ra.stage = v_to.stage
        and ra.reviewer_id in (
          select member_id from pnm_group_hosts where group_id = v_from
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
    select count(*) into v_removed from removed;
  end if;

  with created as (
    insert into review_assignments (application_id, reviewer_id, stage)
    select p_application, h.member_id, v_to.stage
    from pnm_group_hosts h
    where h.group_id = p_to_group
    on conflict do nothing
    returning 1
  )
  select count(*) into v_created from created;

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

create or replace function move_pnm_group_member(p_application uuid, p_to_group uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not current_role_is('admin') then
    raise exception 'only admins can move applicants between PNM groups';
  end if;
  return move_pnm_group_member_core(p_application, p_to_group, auth.uid());
end;
$$;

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

grant execute on function move_pnm_group_member(uuid, uuid) to authenticated;
-- sync_pnm_group_pool is an internal helper of the move; callers go through it.
revoke execute on function sync_pnm_group_pool(uuid) from public, anon, authenticated;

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

-- Body kept byte-for-byte as migration 035 wrote it, so the schema-drift check
-- sees the same function a migrated database has.
create or replace function prevent_audit_mutation()
returns trigger as $$
BEGIN
    RAISE EXCEPTION 'application_events is append-only';
END;
$$ language plpgsql;

create trigger trg_prevent_audit_mutation
before update on application_events
for each row
execute function prevent_audit_mutation();
-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

-- Both helpers are SECURITY DEFINER and owned by the migration role, which owns
-- `users` and therefore bypasses RLS on it. That is deliberate: a policy on
-- `users` that called a plain function querying `users` would recurse forever.
-- This is the classic Supabase footgun; don't "fix" these into normal functions.
--
-- A PostgREST request made with the service-role key counts as an admin (and as
-- staff) here. That key already bypasses RLS; this only stops the protection
-- triggers and function guards from refusing the Worker while authorization
-- moves into it. Temporary — see migration 20260911120000.
create or replace function is_service_role() returns boolean
language sql stable set search_path = public as $$
  select coalesce(
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
    ''
  ) = 'service_role';
$$;

comment on function is_service_role() is
  'True for a PostgREST request made with the service-role key. Temporary: see the Worker authorization migration.';

create or replace function current_role_is(target role) returns boolean
language sql stable security definer set search_path = public as $$
  select (target = 'admin' and is_service_role())
      or exists (
        select 1 from users
        where id = auth.uid() and role = target and is_active
      );
$$;

create or replace function is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select is_service_role()
      or exists (
        select 1 from users
        where id = auth.uid() and role in ('admin', 'member') and is_active
      );
$$;

-- The resume round is decided by name-blind pairwise comparison, so reviewers
-- must not see who they are reading. From the coffee chat onward they meet the
-- candidates in person and names are theirs to see.
create or replace function reviewer_may_see_names() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select current_stage <> 'application' from cycles where is_active limit 1),
    false  -- no active cycle: assume blind, never leak by default
  );
$$;

-- Every table, without exception. A table left out here is fully readable AND
-- writable by anyone holding the anon key, which is public by design.
alter table users                       enable row level security;
alter table cycles                      enable row level security;
alter table questions                   enable row level security;
alter table applications                enable row level security;
alter table application_responses       enable row level security;
alter table documents                   enable row level security;
alter table demographics                enable row level security;
alter table reviews                     enable row level security;
alter table referrals                   enable row level security;
alter table review_assignments          enable row level security;
alter table pairwise_comparisons        enable row level security;
alter table pnm_groups                  enable row level security;
alter table pnm_group_members           enable row level security;
alter table pnm_group_hosts             enable row level security;
alter table round_attendance            enable row level security;
alter table application_events          enable row level security;

-- Applicants see their own application; staff (members and admins) see all applications.
create policy applications_self on applications for select
  using (applicant_id = auth.uid() or is_staff());

create policy applications_insert_self on applications for insert
  with check (applicant_id = auth.uid());

create policy applications_update on applications for update
  using (
    (
      applicant_id = auth.uid()
      and exists (
        select 1 from cycles c
        where c.id = applications.cycle_id
          and (c.applications_close_at is null or now() <= c.applications_close_at)
      )
    )
    or current_role_is('admin')
  )
  with check (
    (
      applicant_id = auth.uid()
      and exists (
        select 1 from cycles c
        where c.id = applications.cycle_id
          and (c.applications_close_at is null or now() <= c.applications_close_at)
      )
    )
    or current_role_is('admin')
  );

create policy responses_read on application_responses for select
  using (
    is_staff()
    or exists (
      select 1 from applications a
      where a.id = application_id and a.applicant_id = auth.uid()
    )
  );

-- THE important one. Demographics is admin-only at the database, not filtered
-- in the browser — anything omitted only in the client is one devtools tab
-- away from being read.
create policy demographics_admin_only on demographics for select
  using (current_role_is('admin'));

create policy demographics_insert_self on demographics for insert
  with check (
    exists (
      select 1 from applications a
      where a.id = application_id and a.applicant_id = auth.uid()
    )
  );

-- A member reads and writes only their own reviews; admins read everything.
create policy reviews_own on reviews for select
  using (reviewer_id = auth.uid() or current_role_is('admin'));

create policy reviews_write_own on reviews for all
  using (reviewer_id = auth.uid() and is_staff())
  with check (reviewer_id = auth.uid() and is_staff());

create policy reviews_admin_write on reviews for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

-- Referrals. Every staff member reads all of them (the "who referred this
-- candidate" view); each writes/edits/deletes only their own, one per candidate
-- (the unique (application_id, author_id) constraint). Admins moderate.
create policy referrals_read_staff on referrals for select
  using (is_staff());

create policy referrals_write_own on referrals for all
  using (author_id = auth.uid() and is_staff())
  with check (author_id = auth.uid() and is_staff());

create policy referrals_admin_all on referrals for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

-- Round-day attendance: write is admin-only, read is available to staff (admins & members)
-- so candidate arrival status is visible across Check-In and Groups screens.
create policy round_attendance_admin_all on round_attendance for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

create policy round_attendance_staff_read on round_attendance for select
  using (is_staff());

create policy pairwise_own on pairwise_comparisons for select
  using (reviewer_id = auth.uid() or current_role_is('admin'));

create policy pairwise_write_own on pairwise_comparisons for update
  using (reviewer_id = auth.uid())
  with check (reviewer_id = auth.uid());

-- Reviewers must be able to reach the name-blocked resume and nothing else.
-- The regular resume and the headshot carry identity.
create policy documents_read on documents for select
  using (
    current_role_is('admin')
    or (current_role_is('member') and kind = 'name_blocked_resume')
    or exists (
      select 1 from applications a
      where a.id = application_id and a.applicant_id = auth.uid()
    )
  );

-- Applicants manage their own uploads and their own answers prior to deadline.
create policy documents_write_own on documents for all
  using (
    current_role_is('admin')
    or exists (
      select 1 from applications a
      join cycles c on c.id = a.cycle_id
      where a.id = application_id
        and a.applicant_id = auth.uid()
        and (c.applications_close_at is null or now() <= c.applications_close_at)
    )
  )
  with check (
    current_role_is('admin')
    or exists (
      select 1 from applications a
      join cycles c on c.id = a.cycle_id
      where a.id = application_id
        and a.applicant_id = auth.uid()
        and (c.applications_close_at is null or now() <= c.applications_close_at)
    )
  );

create policy responses_write_own on application_responses for all
  using (
    current_role_is('admin')
    or exists (
      select 1 from applications a
      join cycles c on c.id = a.cycle_id
      where a.id = application_id
        and a.applicant_id = auth.uid()
        and (c.applications_close_at is null or now() <= c.applications_close_at)
    )
  )
  with check (
    current_role_is('admin')
    or exists (
      select 1 from applications a
      join cycles c on c.id = a.cycle_id
      where a.id = application_id
        and a.applicant_id = auth.uid()
        and (c.applications_close_at is null or now() <= c.applications_close_at)
    )
  );

-- Reference data: readable by anyone signed in, writable only by admins.
-- Without these two, an anon key could rewrite the prompts or advance the
-- cycle to Decision.
create policy cycles_read on cycles for select
  using (auth.uid() is not null);

create policy cycles_admin_write on cycles for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

create policy questions_read on questions for select
  using (auth.uid() is not null);

create policy questions_admin_write on questions for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

-- Staff need each other's names for the team screen, the scoreboard, and every
-- "reviewed by" label. Applicants see only themselves. Members reach applicant
-- accounts only once the round allows names — otherwise this table is a second
-- route around the blinding.
create policy users_read on users for select
  using (
    id = auth.uid()
    or current_role_is('admin')
    or (is_staff() and role <> 'applicant')
    or (is_staff() and reviewer_may_see_names())
  );

create policy users_admin_write on users for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

-- Staff correcting their own name (Settings screen).
--
-- Deliberately NOT an RLS policy. A self-update policy on `users` would also
-- expose `email` (the allowlist join key) and `ucla_uid` (what ties an account
-- to its application row) to the same writer. This touches two columns only.
create or replace function update_own_name(p_first text, p_last text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_first text := btrim(coalesce(p_first, ''));
  v_last  text := btrim(coalesce(p_last,  ''));
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;

  -- Settings is a staff screen. Applicant names come from their application and
  -- are used to match submissions, so they are not self-editable here.
  if not is_staff() then
    raise exception 'only club members and admins can edit their name'
      using errcode = '42501';
  end if;

  if v_first = '' then
    raise exception 'first name is required' using errcode = '22023';
  end if;

  if length(v_first) > 100 or length(v_last) > 100 then
    raise exception 'name is too long' using errcode = '22001';
  end if;

  update users
     set first_name = v_first,
         last_name  = v_last
   where id = auth.uid();
end;
$$;

revoke all on function update_own_name(text, text) from public, anon;
grant execute on function update_own_name(text, text) to authenticated;

-- Staff profile photo. Same reasoning as update_own_name — one column, and the
-- path is validated to name the caller's own object so it cannot be pointed at
-- a colleague's photo. Bucket + storage policies live in the avatars migration.
create or replace function update_own_avatar(p_path text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_path text := nullif(btrim(coalesce(p_path, '')), '');
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;

  if not is_staff() then
    raise exception 'only club members and admins can set a profile photo'
      using errcode = '42501';
  end if;

  if v_path is not null then
    if v_path !~ '^staff/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.(png|jpg|jpeg|webp)$' then
      raise exception 'avatar path must be staff/{your user id}.{png|jpg|jpeg|webp}'
        using errcode = '22023';
    end if;

    if split_part(split_part(v_path, '/', 2), '.', 1)::uuid <> auth.uid() then
      raise exception 'avatar path does not belong to you' using errcode = '42501';
    end if;
  end if;

  update users set avatar_path = v_path where id = auth.uid();
end;
$$;

revoke all on function update_own_avatar(text) from public, anon;
grant execute on function update_own_avatar(text) to authenticated;

create policy review_assignments_read on review_assignments for select
  using (is_staff() or reviewer_id = auth.uid());

create policy review_assignments_admin_write on review_assignments for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

-- The comparison generator runs as an admin; members only submit their own.
create policy pairwise_admin_write on pairwise_comparisons for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

-- Grouping: staff see every group, a PNM sees only the one they are in — they
-- need the time and place of their own coffee chat.
create policy pnm_groups_read on pnm_groups for select
  using (
    is_staff()
    or exists (
      select 1
      from pnm_group_members m
      join applications a on a.id = m.application_id
      where m.group_id = pnm_groups.id and a.applicant_id = auth.uid()
    )
  );

create policy pnm_groups_admin_write on pnm_groups for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

create policy pnm_group_members_read on pnm_group_members for select
  using (
    is_staff()
    or exists (
      select 1 from applications a
      where a.id = application_id and a.applicant_id = auth.uid()
    )
  );

create policy pnm_group_members_admin_write on pnm_group_members for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

create policy pnm_group_hosts_read on pnm_group_hosts for select
  using (
    is_staff()
    or exists (
      select 1
      from pnm_group_members m
      join applications a on a.id = m.application_id
      where m.group_id = pnm_group_hosts.group_id and a.applicant_id = auth.uid()
    )
  );

create policy pnm_group_hosts_admin_write on pnm_group_hosts for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

-- The audit trail is admin-readable and append-only for staff. Nobody edits it.
create policy application_events_read on application_events for select
  using (current_role_is('admin'));

create policy application_events_insert on application_events for insert
  with check (
    is_staff()
    or (
      actor_id = auth.uid()
      and exists (
        select 1 from applications a
        where a.id = application_id and a.applicant_id = auth.uid()
      )
    )
  );

-- ---------------------------------------------------------------------------
-- Reviewer-facing view
-- ---------------------------------------------------------------------------
--
-- `reviewer_applications` (the name-masking view reviewers read for the blind
-- pairwise round) is defined once, further down, next to the per-cycle
-- `reviewer_may_see_names(uuid)` helper it depends on. See "Name-blinding
-- follows each application's own cycle".

-- ---------------------------------------------------------------------------
-- Admin write policies
-- ---------------------------------------------------------------------------

-- Admins undo a bad import, remove a withdrawal, or add a walk-in by hand.
-- The spreadsheet importer never needs these: it is security definer and
-- bypasses RLS, which is why their absence stayed invisible until a delete was
-- attempted and silently removed nothing.
create policy applications_admin_insert on applications for insert
  with check (current_role_is('admin'));

create policy applications_admin_delete on applications for delete
  using (current_role_is('admin'));

create policy demographics_admin_write on demographics for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

-- An applicant may revise their own self-reported demographics.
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

-- ---------------------------------------------------------------------------
-- Staff allowlist, unlinked applications, and spreadsheet import
-- (identical to db/migrations/002; folded in so a fresh apply of this file
--  alone produces the current schema)
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- Who is allowed to be staff
-- ---------------------------------------------------------------------------

create table if not exists staff_allowlist (
  email      citext primary key,
  role       role not null default 'member',
  -- full_name is the legacy single field; first/last are what the invite form
  -- now collects, so signup never has to guess where a name splits.
  full_name  text,
  first_name text,
  last_name  text,
  invited_by uuid references users(id) on delete set null,
  invited_at timestamptz not null default now(),
  claimed_at timestamptz,
  note       text,
  constraint staff_allowlist_role_check check (role in ('admin', 'member'))
);

comment on table staff_allowlist is
  'Emails permitted to hold a staff role. Consulted by handle_new_user() at signup.';

alter table staff_allowlist enable row level security;

create policy staff_allowlist_admin_read on staff_allowlist for select
  using (current_role_is('admin'));

create policy staff_allowlist_admin_write on staff_allowlist for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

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
-- Signup: assign role from the allowlist, and claim any imported application
-- ---------------------------------------------------------------------------


-- ---------------------------------------------------------------------------
-- Application designer: save a cycle's prompt set (admin only)
-- ---------------------------------------------------------------------------

-- Replaces the full ordered question set for a cycle in one transaction: updates
-- prompts the admin kept (matched by id), inserts new ones (generating a stable
-- key), deletes prompts the admin removed, and renumbers `position` to array
-- order. Deleting a prompt cascades its application_responses, so the designer
-- warns before removing a prompt that already has answers.
create or replace function save_cycle_questions(p_cycle uuid, p_questions jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  item     jsonb;
  idx      int := 0;
  keep_ids uuid[] := '{}';
  q_id     uuid;
  new_key  text;
begin
  if not current_role_is('admin') then
    raise exception 'only administrators may edit the application' using errcode = '42501';
  end if;

  if p_questions is null or jsonb_typeof(p_questions) <> 'array' then
    raise exception 'p_questions must be a JSON array' using errcode = '22000';
  end if;

  -- Push existing positions out of the way so the unique constraint cannot collide
  update questions set position = position + 1000 where cycle_id = p_cycle;

  for item in select * from jsonb_array_elements(p_questions) loop
    q_id := nullif(item ->> 'id', '')::uuid;

    if q_id is not null and exists (
      select 1 from questions where id = q_id and cycle_id = p_cycle
    ) then
      update questions set
        prompt      = coalesce(nullif(item ->> 'prompt', ''), prompt),
        help_text   = nullif(item ->> 'help_text', ''),
        is_scored   = coalesce((item ->> 'is_scored')::boolean, is_scored),
        is_required = coalesce((item ->> 'is_required')::boolean, is_required),
        word_limit  = nullif(item ->> 'word_limit', '')::smallint,
        type        = coalesce(nullif(item ->> 'type', ''), 'text'),
        options     = coalesce(item -> 'options', '[]'::jsonb),
        position    = idx
      where id = q_id;
      keep_ids := keep_ids || q_id;
    else
      new_key := coalesce(
        nullif(item ->> 'key', ''),
        'q_' || substr(md5(gen_random_uuid()::text), 1, 10)
      );
      insert into questions (
        cycle_id, key, position, prompt, help_text, is_scored, is_required, word_limit, type, options
      ) values (
        p_cycle,
        new_key,
        idx,
        coalesce(nullif(item ->> 'prompt', ''), 'Untitled prompt'),
        nullif(item ->> 'help_text', ''),
        coalesce((item ->> 'is_scored')::boolean, true),
        coalesce((item ->> 'is_required')::boolean, true),
        nullif(item ->> 'word_limit', '')::smallint,
        coalesce(nullif(item ->> 'type', ''), 'text'),
        coalesce(item -> 'options', '[]'::jsonb)
      ) returning id into q_id;
      keep_ids := keep_ids || q_id;
    end if;

    idx := idx + 1;
  end loop;

  delete from questions where cycle_id = p_cycle and not (id = any(keep_ids));

  return (
    select coalesce(jsonb_agg(to_jsonb(q) order by q.position), '[]'::jsonb)
    from questions q where q.cycle_id = p_cycle
  );
end;
$$;

revoke all on function save_cycle_questions(uuid, jsonb) from public, anon;
grant execute on function save_cycle_questions(uuid, jsonb) to authenticated;

create or replace function update_cycle_field_config(p_cycle uuid, p_config jsonb)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not current_role_is('admin') then
    raise exception 'only administrators may edit the cycle configuration' using errcode = '42501';
  end if;

  update cycles set field_config = p_config where id = p_cycle;
end;
$$;

-- 043 shipped this without privilege statements, so PUBLIC kept its default
-- EXECUTE. The admin gate above still holds, but the call surface is narrowed
-- here to match every other admin RPC. Migration 056 applies the same to live.
revoke all on function update_cycle_field_config(uuid, jsonb) from public, anon;
grant execute on function update_cycle_field_config(uuid, jsonb) to authenticated;


-- ---------------------------------------------------------------------------
-- Cycle lifecycle (identical to db/migrations/004)
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- Name-blinding follows each application's own cycle
-- ---------------------------------------------------------------------------

-- The no-argument version still exists for the users_read policy, where the
-- question really is about the live cycle.
create or replace function reviewer_may_see_names(p_cycle uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select current_stage <> 'application' from cycles where id = p_cycle),
    false  -- unknown cycle: assume blind
  );
$$;

comment on function reviewer_may_see_names(uuid) is
  'False while that cycle is at its resume round. Per-cycle, so browsing a past cycle is not governed by the live one.';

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
  'Candidate ' || upper(right(a.id::text, 4)) as display_code,
  case when (current_role_is('admin') or c.current_stage <> 'application') then a.first_name else null end as first_name,
  case when (current_role_is('admin') or c.current_stage <> 'application') then a.last_name  else null end as last_name,
  case when (current_role_is('admin') or c.current_stage <> 'application') then a.full_name  else null end as full_name,
  case when (current_role_is('admin') or c.current_stage <> 'application') then a.email      else null end as email,
  case when (current_role_is('admin') or c.current_stage <> 'application') then a.phone      else null end as phone,
  (current_role_is('admin') or c.current_stage <> 'application') as names_visible,
  a.cohort
from applications a
left join cycles c on c.id = a.cycle_id
where is_staff();

grant select on reviewer_applications to authenticated;

-- ---------------------------------------------------------------------------
-- Everyone signed in can see which cycles exist
-- ---------------------------------------------------------------------------

-- Applicants need the name and dates of the cycle they applied to; the list is
-- not sensitive. Writes stay admin-only via the existing cycles_admin_write.
drop policy if exists cycles_read on cycles;
create policy cycles_read on cycles for select
  using (auth.uid() is not null);

revoke select on cycles from authenticated, anon, public;
grant select (
  id, name, season, year, is_active, current_stage, current_phase,
  applications_open_at, applications_close_at, round_started_at, round_ends_at,
  decisions_release_at, target_class_size, field_config, created_at, updated_at
) on cycles to authenticated;
grant select on cycles to service_role;

-- ---------------------------------------------------------------------------
-- Create a cycle, with its prompts
-- ---------------------------------------------------------------------------

create or replace function create_cycle(
  p_name                  text,
  p_season                season,
  p_year                  smallint,
  p_applications_open_at  timestamptz,
  p_applications_close_at timestamptz,
  p_target_class_size     smallint,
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
  if not current_role_is('admin') then
    raise exception 'only an admin may create a cycle' using errcode = '42501';
  end if;

  if coalesce(trim(p_name), '') = '' then
    raise exception 'The cycle needs a name.' using errcode = '22000';
  end if;

  if p_applications_close_at <= p_applications_open_at then
    raise exception 'Applications must close after they open.' using errcode = '22000';
  end if;

  if p_target_class_size <= 0 then
    raise exception 'Target class size must be at least 1.' using errcode = '22000';
  end if;

  if exists (select 1 from cycles where season = p_season and year = p_year) then
    raise exception 'A % % cycle already exists.', p_season, p_year using errcode = '23505';
  end if;

  insert into cycles (
    name, season, year, current_stage,
    applications_open_at, applications_close_at,
    round_started_at, round_ends_at, decisions_release_at,
    target_class_size, is_active
  ) values (
    trim(p_name), p_season, p_year, 'application',
    p_applications_open_at, p_applications_close_at,
    p_applications_open_at, p_applications_close_at, p_decisions_release_at,
    p_target_class_size, false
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
    insert into questions (cycle_id, key, position, prompt, help_text, is_scored, is_required, word_limit, type, options)
    select new_id, key, position, prompt, help_text, is_scored, is_required, word_limit, type, options
    from questions where cycle_id = source;
    get diagnostics copied = row_count;
  end if;

  if copied = 0 then
    insert into questions (cycle_id, key, position, prompt, is_scored, is_required, word_limit, type, options) values
      (new_id, 'why_tbg', 0, 'Why The Bruin Group?', true, true, 250, 'text', '[]'::jsonb),
      (new_id, 'why_consulting', 1, 'Why Consulting?', true, true, 250, 'text', '[]'::jsonb),
      (new_id, 'fun', 2, 'Tell us something about you that would not show up on a resume.', false, false, 150, 'text', '[]'::jsonb),
      (new_id, 'additional_comments', 3, 'Anything else you would like us to know?', false, false, 200, 'text', '[]'::jsonb);
    copied := 4;
  end if;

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

revoke all on function create_cycle(text, season, smallint, timestamptz, timestamptz, smallint, timestamptz, boolean, uuid) from public, anon;
grant execute on function create_cycle(text, season, smallint, timestamptz, timestamptz, smallint, timestamptz, boolean, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Switch which cycle is live
-- ---------------------------------------------------------------------------

-- One statement, one transaction. Two client calls would trip the single-active
-- unique index in between, or leave no active cycle if the second one failed.
create or replace function activate_cycle(p_cycle uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not current_role_is('admin') then
    raise exception 'only an admin may change the active cycle' using errcode = '42501';
  end if;

  if not exists (select 1 from cycles where id = p_cycle) then
    raise exception 'No such cycle.' using errcode = '22000';
  end if;

  update cycles set is_active = false where is_active and id <> p_cycle;
  update cycles set is_active = true where id = p_cycle;

  return jsonb_build_object('id', p_cycle, 'active', true);
end;
$$;

revoke all on function activate_cycle(uuid) from public, anon;
grant execute on function activate_cycle(uuid) to authenticated;

create or replace function close_cycle(p_cycle uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not current_role_is('admin') then
    raise exception 'only an admin may close a cycle' using errcode = '42501';
  end if;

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

revoke all on function close_cycle(uuid) from public, anon;
grant execute on function close_cycle(uuid) to authenticated;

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
  if not current_role_is('admin') then
    raise exception 'only an admin may delete a cycle' using errcode = '42501';
  end if;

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

revoke all on function delete_cycle(uuid) from public, anon;
grant execute on function delete_cycle(uuid) to authenticated;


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

-- Readable by staff so the Team screen can explain why a promotion was refused.
create policy staff_email_domains_read on staff_email_domains for select
  using (is_staff());

create policy staff_email_domains_admin_write on staff_email_domains for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

-- Admin-only access to a cycle's Google Form webhook secret. The secret is
-- never in the columns the client selects from `cycles`; it is only ever read
-- or changed through these functions, which back the Google Form admin page.
create or replace function get_cycle_webhook_secret(p_cycle uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  target record;
begin
  if not current_role_is('admin') then
    raise exception 'only administrators may view the webhook secret' using errcode = '42501';
  end if;

  if p_cycle is not null then
    select id, name, webhook_secret, is_active into target from cycles where id = p_cycle;
  else
    select id, name, webhook_secret, is_active into target from cycles where is_active limit 1;
  end if;

  if target.id is null then
    raise exception 'cycle not found' using errcode = '22000';
  end if;

  return jsonb_build_object(
    'cycle_id', target.id,
    'cycle_name', target.name,
    'is_active', target.is_active,
    'webhook_secret', target.webhook_secret
  );
end;
$$;

create or replace function rotate_cycle_webhook_secret(p_cycle uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  new_secret text;
begin
  if not current_role_is('admin') then
    raise exception 'only administrators may rotate the webhook secret' using errcode = '42501';
  end if;

  new_secret := encode(gen_random_bytes(16), 'hex');

  update cycles set webhook_secret = new_secret where id = p_cycle;

  if not found then
    raise exception 'cycle not found' using errcode = '22000';
  end if;

  return jsonb_build_object('cycle_id', p_cycle, 'webhook_secret', new_secret);
end;
$$;

revoke all on function get_cycle_webhook_secret(uuid) from public, anon;
revoke all on function rotate_cycle_webhook_secret(uuid) from public, anon;
grant execute on function get_cycle_webhook_secret(uuid) to authenticated;
grant execute on function rotate_cycle_webhook_secret(uuid) to authenticated;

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

drop trigger if exists staff_allowlist_domain on staff_allowlist;
create trigger staff_allowlist_domain
  before insert or update of role, email on staff_allowlist
  for each row execute function enforce_staff_email_domain();

-- ---------------------------------------------------------------------------
-- Signup: an off-domain address quietly becomes an applicant
-- ---------------------------------------------------------------------------

-- Downgrading rather than raising matters: raising here would abort the signup
-- itself, so a stale allowlist row would leave someone unable to create any
-- account at all.
-- Best-effort first/last split for legacy single-field names. A name with no
-- space is all first name and an EMPTY surname: the old inline version used
-- substr(n, strpos(n,' ') + 1), and strpos returns 0 when there is no space, so
-- 'Cher' came back as first 'Cher', last 'Cher' and stored as "Cher Cher".
-- New invites carry both parts separately and must not call this.
create or replace function split_full_name(p_name text)
returns table (first_name text, last_name text)
language sql immutable as $$
  with cleaned as (
    select btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')) as n
  )
  select
    case when n = '' then '' else split_part(n, ' ', 1) end,
    case
      when n = '' then ''
      when strpos(n, ' ') = 0 then ''
      else substr(n, strpos(n, ' ') + 1)
    end
  from cleaned;
$$;

create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  allowed_role role;
  first_name   text := btrim(coalesce(new.raw_user_meta_data ->> 'first_name', ''));
  last_name    text := btrim(coalesce(new.raw_user_meta_data ->> 'last_name', ''));
  new_ucla_uid varchar(9) := new.raw_user_meta_data ->> 'ucla_uid';
begin
  select a.role into allowed_role
  from staff_allowlist a
  where a.email = new.email;

  -- Belt and braces: the allowlist should never hold an off-domain address, but
  -- if one predates the rule it does not grant anything.
  if allowed_role is not null and not email_domain_allows_staff(new.email::citext) then
    allowed_role := null;
  end if;

  -- The signup form supplies its own names; only reach for the invite when it
  -- did not. Explicit allowlist columns win over the legacy single field.
  if first_name = '' and allowed_role is not null then
    select btrim(coalesce(a.first_name, s.first_name)),
           btrim(coalesce(a.last_name,  s.last_name))
      into first_name, last_name
    from staff_allowlist a
    cross join lateral split_full_name(a.full_name) s
    where a.email = new.email;
  end if;

  perform set_config('ats.bypass_users_protect', '1', true);

  insert into public.users (id, first_name, last_name, email, role, ucla_uid)
  values (
    new.id,
    coalesce(nullif(first_name, ''), split_part(new.email, '@', 1)),
    coalesce(last_name, ''),
    new.email,
    coalesce(allowed_role, 'applicant'),
    new_ucla_uid
  )
  on conflict (id) do nothing;

  if allowed_role is not null then
    update staff_allowlist set claimed_at = now() where email = new.email;
  end if;

  if new_ucla_uid is not null then
    update applications
       set applicant_id = new.id
     where applicant_id is null
       and ucla_uid = new_ucla_uid
       and lower(email) = lower(new.email::text)
       and cycle_id = (select id from cycles where is_active limit 1);
  else
    update applications
       set applicant_id = new.id
     where applicant_id is null
       and lower(email) = lower(new.email::text)
       and cycle_id = (select id from cycles where is_active limit 1);
  end if;

  perform set_config('ats.bypass_users_protect', '', true);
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

drop policy if exists round_categories_read on round_categories;
create policy round_categories_read on round_categories for select using (auth.uid() is not null);
drop policy if exists round_categories_admin on round_categories;
create policy round_categories_admin on round_categories for all
  using (current_role_is('admin')) with check (current_role_is('admin'));

drop policy if exists rubric_bands_read on rubric_bands;
create policy rubric_bands_read on rubric_bands for select using (auth.uid() is not null);
drop policy if exists rubric_bands_admin on rubric_bands;
create policy rubric_bands_admin on rubric_bands for all
  using (current_role_is('admin')) with check (current_role_is('admin'));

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
    ('application',    'resume',             'Resume',                  0),
    ('application',    'why_tbg',            'Why The Bruin Group?',    1),
    ('application',    'why_consulting',     'Why Consulting?',         2),
    ('coffee_chat',    'overall',            'Overall Rating',          0),
    ('group_showcase', 'overall',            'Overall Rating',          0),
    ('final_round',    'overall',            'Overall Rating',          0),
    ('decision',       'overall',            'Overall Rating',          0)
  ) as v(stage, key, label, position)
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
create or replace view review_scores with (security_barrier = true) as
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
) s on true
where is_staff();

comment on view review_scores is
  'Per-review score metrics. Filtered to staff only to prevent applicant score snooping.';

grant select on review_scores to authenticated;

-- Per application and round: the consensus number the deliberation screens show.
create or replace view application_scores with (security_barrier = true) as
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
where is_staff()
group by rs.application_id, rs.cycle_id, rs.stage;

comment on view application_scores is
  'Aggregated application score metrics per stage. Filtered to staff only.';

grant select on application_scores to authenticated;

-- ---------------------------------------------------------------------------
-- Calibrated ranking (Bradley-Terry)
-- ---------------------------------------------------------------------------

-- A faithful port of the TypeScript solver: gradient ascent on the log
-- likelihood with L2 regularization, then centered and squashed so scores land
-- in (0, 1) and are comparable within a pool.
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
  if not is_staff() then
    raise exception 'only club staff may read rankings' using errcode = '42501';
  end if;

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
      and a.stage = 'application'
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

revoke all on function application_rankings(uuid, applicant_pool) from public, anon;
grant execute on function application_rankings(uuid, applicant_pool) to authenticated;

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
--     candidate seen by average-bias reviewers gets adjusted ≈ raw).
--
-- Caveat: the split between candidate and reviewer effects is only globally
-- comparable when the reviewer×candidate assignment graph is connected. With
-- disjoint assignment islands the per-island split is arbitrary up to a
-- constant; the global μ and zero-centering keep results sane but not provably
-- comparable across islands. For a single round of a club cohort this is
-- almost always fine.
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
  m         integer;            -- observations
  mu        double precision;
  c         double precision[]; -- candidate effects
  r         double precision[]; -- reviewer effects
  c_sum     double precision[];
  c_cnt     integer[];
  r_sum     double precision[];
  r_cnt     integer[];
  it        integer;
  k         integer;
  i         integer;
  rmean     double precision;
  lambda    constant double precision := 1.0; -- reviewer-effect shrinkage
  iters     constant integer          := 100;
begin
  if not is_staff() then
    raise exception 'only club staff may read scores' using errcode = '42501';
  end if;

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
  m := coalesce(array_length(v_ov, 1), 0);

  select avg(x) into mu from unnest(v_ov) x;

  c := array_fill(0::double precision, array[n]);
  r := array_fill(0::double precision, array[nr]);

  for it in 1..iters loop
    -- Candidate effects: mean residual after removing μ and the reviewer effect.
    c_sum := array_fill(0::double precision, array[n]);
    c_cnt := array_fill(0, array[n]);
    for k in 1..m loop
      c_sum[v_oa[k]] := c_sum[v_oa[k]] + (v_ov[k] - mu - r[v_or[k]]);
      c_cnt[v_oa[k]] := c_cnt[v_oa[k]] + 1;
    end loop;
    for i in 1..n loop
      if c_cnt[i] > 0 then
        c[i] := c_sum[i] / c_cnt[i];
      end if;
    end loop;

    -- Reviewer effects: ridge-regularized mean residual after μ and candidate.
    r_sum := array_fill(0::double precision, array[nr]);
    r_cnt := array_fill(0, array[nr]);
    for k in 1..m loop
      r_sum[v_or[k]] := r_sum[v_or[k]] + (v_ov[k] - mu - c[v_oa[k]]);
      r_cnt[v_or[k]] := r_cnt[v_or[k]] + 1;
    end loop;
    for i in 1..nr loop
      r[i] := r_sum[i] / (r_cnt[i] + lambda);
    end loop;

    -- Anchor: reviewer effects sum to zero, keeping μ + candidate on-scale.
    select avg(x) into rmean from unnest(r) x;
    for i in 1..nr loop
      r[i] := r[i] - rmean;
    end loop;
  end loop;

  -- Subquery columns are aliased to non-OUT names (mean_val/cnt) so plpgsql
  -- never confuses them with the RETURNS TABLE output columns.
  return query
  select
    v_app_ids[gs.idx],
    agg.mean_val,
    round((mu + c[gs.idx])::numeric, 4),
    round((mu + c[gs.idx] - agg.mean_val)::numeric, 4),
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

revoke all on function application_scores_adjusted(uuid, stage) from public, anon;
grant execute on function application_scores_adjusted(uuid, stage) to authenticated;

-- ---------------------------------------------------------------------------
-- Round note corpus (for TF-IDF word clouds)
-- ---------------------------------------------------------------------------
--
-- All submitted note text for a round, one row per candidate. The applicants
-- drawer uses the target candidate's row as the document and every other row as
-- the corpus, so distinctive terms outrank pool-wide filler.
create or replace function round_review_notes(p_cycle uuid, p_stage stage)
returns table (
  application_id uuid,
  notes          text
)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_staff() then
    raise exception 'only club staff may read notes' using errcode = '42501';
  end if;

  return query
  select r.application_id, string_agg(nf.value, ' ')
  from reviews r
  join applications a on a.id = r.application_id
  cross join lateral jsonb_each_text(coalesce(r.note_fields, '{}'::jsonb)) as nf(key, value)
  where a.cycle_id = p_cycle and r.stage = p_stage
    and r.submitted_at is not null
  group by r.application_id;
end;
$$;

revoke all on function round_review_notes(uuid, stage) from public, anon;
grant execute on function round_review_notes(uuid, stage) to authenticated;


-- ---------------------------------------------------------------------------
-- Reviewer calibration
-- ---------------------------------------------------------------------------

-- Assigned work versus finished work, plus the mean score each reviewer gives —
-- which is what makes a harsh or lenient grader visible on the scoreboard.
create or replace function reviewer_progress(p_cycle uuid)
returns table (
  reviewer_id      uuid,
  full_name        text,
  email            text,
  role             role,
  assigned         integer,
  complete         integer,
  in_progress      integer,
  not_started      integer,
  mean_score       numeric,
  last_activity_at timestamptz
)
language sql stable security definer set search_path = public as $$
  with assignments as (
    -- Filter by the round the club is currently running, not the candidate's
    -- cohort stage. During the Final Round event the cohort sits at
    -- `group_showcase` while assignments carry `final_round`, so `ra.stage`
    -- must be reconciled against `cycles.current_stage`, not `a.stage`.
    select ra.reviewer_id, ra.application_id, ra.stage
    from review_assignments ra
    join applications a on a.id = ra.application_id
    join cycles c on c.id = a.cycle_id
    where a.cycle_id = p_cycle and ra.stage = c.current_stage
  ),
  joined as (
    select
      asg.reviewer_id,
      asg.application_id,
      rs.submitted_at,
      rs.is_complete,
      rs.overall_score
    from assignments asg
    left join review_scores rs
      on rs.application_id = asg.application_id
     and rs.reviewer_id = asg.reviewer_id
     and rs.stage = asg.stage
  )
  select
    u.id,
    u.full_name,
    u.email::text,
    u.role,
    count(j.application_id)::integer,
    count(*) filter (where j.submitted_at is not null and j.is_complete)::integer,
    count(*) filter (where j.submitted_at is null and j.overall_score is not null
                        or (j.submitted_at is not null and not j.is_complete))::integer,
    count(*) filter (where j.submitted_at is null and j.overall_score is null)::integer,
    avg(j.overall_score) filter (where j.submitted_at is not null and j.is_complete),
    max(j.submitted_at)
  from joined j
  join users u on u.id = j.reviewer_id
  where is_staff()
  group by u.id, u.full_name, u.email, u.role
  order by u.full_name;
$$;

revoke all on function reviewer_progress(uuid) from public, anon;
grant execute on function reviewer_progress(uuid) to authenticated;

-- The resume round is decided by pairwise comparison, not 1-5 scores, so
-- reviewer_progress() has nothing to say about it. This is the pairwise
-- equivalent: comparisons assigned, submitted, and still open per reviewer.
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
    and is_staff()
  group by u.id, u.full_name, u.email, u.role
  order by u.full_name;
$$;

revoke all on function pairwise_reviewer_progress(uuid, applicant_pool) from public, anon;
grant execute on function pairwise_reviewer_progress(uuid, applicant_pool) to authenticated;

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

grant execute on function rebalance_pairwise_comparisons(jsonb) to authenticated;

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
-- New cycles inherit the rubric
-- ---------------------------------------------------------------------------

create or replace function copy_round_config(p_from uuid, p_to uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not current_role_is('admin') then
    raise exception 'only an admin may copy round configuration' using errcode = '42501';
  end if;

  insert into round_categories (cycle_id, stage, key, label, position)
  select p_to, stage, key, label, position from round_categories where cycle_id = p_from
  on conflict do nothing;

  insert into rubric_bands (cycle_id, stage, category_key, score, title, detail)
  select p_to, stage, category_key, score, title, detail from rubric_bands where cycle_id = p_from
  on conflict do nothing;
end;
$$;

revoke all on function copy_round_config(uuid, uuid) from public, anon;
grant execute on function copy_round_config(uuid, uuid) to authenticated;

comment on function copy_round_config(uuid, uuid) is
  'Copies round categories and rubric bands from one cycle to another. Restricted to administrators.';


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

  -- Copy the sibling cycle's config inline. This trigger is itself the
  -- authorization boundary (SECURITY DEFINER, and only an admin can insert a
  -- cycle), so it must NOT route through copy_round_config(), whose admin gate
  -- rejects any non-JWT insert path the comment above promises to serve — the
  -- SQL editor, an import, a test fixture.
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
-- Migration 009: Demographics Aggregation RPC (get_demographics_breakdown)
-- ---------------------------------------------------------------------------

create or replace function get_demographics_breakdown(p_cycle uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  target_cycle_id uuid;
  result          jsonb;
begin
  if not current_role_is('admin') then
    raise exception 'only administrators may view demographic breakdowns' using errcode = '42501';
  end if;

  if p_cycle is not null then
    select id into target_cycle_id from cycles where id = p_cycle;
  else
    select id into target_cycle_id from cycles where is_active limit 1;
  end if;

  if target_cycle_id is null then
    return jsonb_build_object(
      'ok', false,
      'error', 'No cycle found',
      'cycle_id', null,
      'total_applicants', 0,
      'total_demographics', 0,
      'by_stage', '{}'::jsonb
    );
  end if;

  select jsonb_build_object(
    'ok', true,
    'cycle_id', target_cycle_id,
    'total_applicants', (
      select count(*) from applications where cycle_id = target_cycle_id
    ),
    'total_demographics', (
      select count(distinct d.application_id)
      from demographics d
      join applications a on a.id = d.application_id
      where a.cycle_id = target_cycle_id
    ),
    'by_stage', (
      select jsonb_object_agg(
        st.stage_val,
        jsonb_build_object(
          'applicant_count', (
            select count(*) from applications a
            where a.cycle_id = target_cycle_id and a.stage = st.stage_val::stage
          ),
          'demographics_count', (
            select count(distinct d.application_id)
            from demographics d
            join applications a on a.id = d.application_id
            where a.cycle_id = target_cycle_id and a.stage = st.stage_val::stage
          ),
          'gender', coalesce((
            select jsonb_object_agg(sub.g, sub.cnt)
            from (
              select d.gender::text as g, count(*) as cnt
              from demographics d
              join applications a on a.id = d.application_id
              where a.cycle_id = target_cycle_id and a.stage = st.stage_val::stage
              group by d.gender
            ) sub
          ), '{}'::jsonb),
          'race_ethnicity', coalesce((
            select jsonb_object_agg(sub.r, sub.cnt)
            from (
              select unnest(d.race_ethnicity)::text as r, count(*) as cnt
              from demographics d
              join applications a on a.id = d.application_id
              where a.cycle_id = target_cycle_id and a.stage = st.stage_val::stage
              group by 1
            ) sub
          ), '{}'::jsonb),
          'first_gen', coalesce((
            select jsonb_object_agg(sub.fg, sub.cnt)
            from (
              select d.first_gen::text as fg, count(*) as cnt
              from demographics d
              join applications a on a.id = d.application_id
              where a.cycle_id = target_cycle_id and a.stage = st.stage_val::stage
              group by d.first_gen
            ) sub
          ), '{}'::jsonb),
          'school', coalesce((
            select jsonb_object_agg(sub.sc, sub.cnt)
            from (
              select d.school::text as sc, count(*) as cnt
              from demographics d
              join applications a on a.id = d.application_id
              where a.cycle_id = target_cycle_id and a.stage = st.stage_val::stage
              group by d.school
            ) sub
          ), '{}'::jsonb)
        )
      )
      from (
        -- Cohort stages only: `final_round` shares Group Showcase's cohort.
        select unnest(array[
          'application', 'coffee_chat', 'group_showcase', 'decision'
        ]) as stage_val
      ) st
    )
  ) into result;

  return result;
end;
$$;

revoke all on function get_demographics_breakdown(uuid) from public, anon;
grant execute on function get_demographics_breakdown(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Deliberation votes
-- ---------------------------------------------------------------------------

-- Member deliberation votes are kept separate from interview rubric reviews so a
-- reviewer who both graded a round and votes in deliberation never overwrites
-- their own rubric review. One 1–5 vote per candidate, voter, and stage.
create table if not exists deliberation_votes (
  id             uuid primary key default gen_random_uuid(),
  cycle_id       uuid not null references cycles(id) on delete cascade,
  application_id uuid not null references applications(id) on delete cascade,
  user_id        uuid not null references users(id) on delete restrict,
  stage          stage not null,
  score          integer not null check (score between 1 and 5),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (application_id, user_id, stage)
);

create index if not exists deliberation_votes_app_stage_idx on deliberation_votes (application_id, stage);
create index if not exists deliberation_votes_cycle_stage_idx on deliberation_votes (cycle_id, stage);
create index if not exists deliberation_votes_user_idx on deliberation_votes (user_id);

alter table deliberation_votes enable row level security;

-- Protect vote secrecy: members read own votes; admins read all
drop policy if exists deliberation_votes_select on deliberation_votes;
create policy deliberation_votes_select on deliberation_votes
  for select using (user_id = auth.uid() or current_role_is('admin'));

-- Staff can insert their own votes
drop policy if exists deliberation_votes_insert on deliberation_votes;
create policy deliberation_votes_insert on deliberation_votes
  for insert with check (
    is_staff() and user_id = auth.uid()
  );

-- Allow staff to update their own votes, or admins to manage
drop policy if exists deliberation_votes_update on deliberation_votes;
create policy deliberation_votes_update on deliberation_votes
  for update using (
    (is_staff() and user_id = auth.uid()) or current_role_is('admin')
  ) with check (
    (is_staff() and user_id = auth.uid()) or current_role_is('admin')
  );

-- Allow staff to delete their own votes, or admins to manage
drop policy if exists deliberation_votes_delete on deliberation_votes;
create policy deliberation_votes_delete on deliberation_votes
  for delete using (
    (is_staff() and user_id = auth.uid()) or current_role_is('admin')
  );

-- Trigger: non-admin members may only cast or modify votes during 'deliberation'
create or replace function protect_deliberation_vote_phase() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_phase round_phase;
begin
  if current_role_is('admin') then return coalesce(new, old); end if;

  select c.current_phase into v_phase
  from cycles c
  join applications a on a.cycle_id = c.id
  where a.id = coalesce(new.application_id, old.application_id);

  if v_phase is distinct from 'deliberation' then
    raise exception 'deliberation votes can only be cast or modified during the deliberation phase' using errcode = 'P0001';
  end if;

  return coalesce(new, old);
end;
$$;

drop trigger if exists protect_deliberation_vote_phase_trg on deliberation_votes;
create trigger protect_deliberation_vote_phase_trg
  before insert or update or delete on deliberation_votes
  for each row execute function protect_deliberation_vote_phase();

-- Bias-adjusted scoring engine for deliberation votes (two-way additive model:
-- ridge-regularized alternating means over candidate and voter effects).
create or replace function deliberation_scores_adjusted(p_cycle uuid, p_stage stage)
returns table (
  application_id uuid,
  raw_mean       numeric,
  adjusted_mean  numeric,
  adjustment     numeric,
  n_reviews      integer,
  low_score      numeric,
  high_score     numeric
)
language plpgsql stable security definer set search_path = public as $$
declare
  v_app_ids   uuid[];
  v_voter_ids uuid[];
  v_oa        integer[];          -- observation -> candidate index
  v_ovr       integer[];          -- observation -> voter index
  v_ov        double precision[]; -- observation -> score
  n           integer;            -- candidates
  nr          integer;            -- voters
  m           integer;            -- observations
  mu          double precision;
  c           double precision[]; -- candidate effects
  r           double precision[]; -- voter effects
  c_sum       double precision[];
  c_cnt       integer[];
  r_sum       double precision[];
  r_cnt       integer[];
  it          integer;
  k           integer;
  i           integer;
  rmean       double precision;
  lambda      constant double precision := 1.0; -- voter-effect shrinkage
  iters       constant integer          := 100;
begin
  if not is_staff() then
    raise exception 'only club staff may read scores' using errcode = '42501';
  end if;

  select array_agg(distinct dv.application_id order by dv.application_id)
    into v_app_ids
  from deliberation_votes dv
  where dv.cycle_id = p_cycle and dv.stage = p_stage;

  n := coalesce(array_length(v_app_ids, 1), 0);
  if n = 0 then
    return;
  end if;

  select array_agg(distinct dv.user_id order by dv.user_id)
    into v_voter_ids
  from deliberation_votes dv
  where dv.cycle_id = p_cycle and dv.stage = p_stage;
  nr := coalesce(array_length(v_voter_ids, 1), 0);

  with obs as (
    select
      array_position(v_app_ids, dv.application_id) as oa,
      array_position(v_voter_ids, dv.user_id)       as ovr,
      (dv.score)::double precision                  as s
    from deliberation_votes dv
    where dv.cycle_id = p_cycle and dv.stage = p_stage
  )
  select
    coalesce(array_agg(oa),  '{}'::integer[]),
    coalesce(array_agg(ovr), '{}'::integer[]),
    coalesce(array_agg(s),   '{}'::double precision[])
    into v_oa, v_ovr, v_ov
  from obs;

  m := coalesce(array_length(v_ov, 1), 0);
  if m = 0 then
    return;
  end if;

  select avg(val) into mu from unnest(v_ov) as val;

  c := array_fill(0.0::double precision, array[n]);
  r := array_fill(0.0::double precision, array[nr]);

  for it in 1..iters loop
    c_sum := array_fill(0.0::double precision, array[n]);
    c_cnt := array_fill(0, array[n]);
    for k in 1..m loop
      c_sum[v_oa[k]] := c_sum[v_oa[k]] + (v_ov[k] - mu - r[v_ovr[k]]);
      c_cnt[v_oa[k]] := c_cnt[v_oa[k]] + 1;
    end loop;
    for i in 1..n loop
      if c_cnt[i] > 0 then
        c[i] := c_sum[i] / c_cnt[i];
      end if;
    end loop;

    r_sum := array_fill(0.0::double precision, array[nr]);
    r_cnt := array_fill(0, array[nr]);
    for k in 1..m loop
      r_sum[v_ovr[k]] := r_sum[v_ovr[k]] + (v_ov[k] - mu - c[v_oa[k]]);
      r_cnt[v_ovr[k]] := r_cnt[v_ovr[k]] + 1;
    end loop;
    for i in 1..nr loop
      r[i] := r_sum[i] / (r_cnt[i] + lambda);
    end loop;

    select avg(val) into rmean from unnest(r) as val;
    for i in 1..nr loop
      r[i] := r[i] - coalesce(rmean, 0.0);
    end loop;
  end loop;

  return query
  with stats as (
    select
      dv.application_id,
      avg(dv.score::numeric)   as raw_avg,
      count(*)::integer        as vote_cnt,
      min(dv.score::numeric)   as min_s,
      max(dv.score::numeric)   as max_s
    from deliberation_votes dv
    where dv.cycle_id = p_cycle and dv.stage = p_stage
    group by dv.application_id
  )
  select
    v_app_ids[idx] as application_id,
    round(s.raw_avg, 2) as raw_mean,
    round(greatest(1.0, least(5.0, (mu + c[idx])))::numeric, 2) as adjusted_mean,
    round((greatest(1.0, least(5.0, (mu + c[idx])))::numeric - s.raw_avg), 2) as adjustment,
    s.vote_cnt as n_reviews,
    s.min_s    as low_score,
    s.max_s    as high_score
  from generate_subscripts(v_app_ids, 1) as idx
  join stats s on s.application_id = v_app_ids[idx];
end;
$$;

revoke all on function deliberation_scores_adjusted(uuid, stage) from public, anon;
grant execute on function deliberation_scores_adjusted(uuid, stage) to authenticated;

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
  v_target_class  smallint;
  v_result        jsonb;
begin
  -- Security Gate: Admin Only
  if not current_role_is('admin') then
    raise exception 'only administrators can access stage deliberation data'
      using errcode = '42501';
  end if;

  -- Collapse final_round into group_showcase cohort gate
  v_cohort_stage := case when p_stage = 'final_round' then 'group_showcase'::stage else p_stage end;

  select target_class_size into v_target_class
  from cycles
  where id = p_cycle;

  if v_target_class is null then
    v_target_class := 12;
  end if;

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
    from application_rankings(p_cycle) ar
    where ar.application_id in (select id from app_list)
  )
  select jsonb_build_object(
    'stage', v_cohort_stage,
    'cycleId', p_cycle,
    'targetClassSize', v_target_class,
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

revoke all on function get_stage_deliberation_data(uuid, stage) from public, anon;
grant execute on function get_stage_deliberation_data(uuid, stage) to authenticated;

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
  -- Security Gate: Admin Only (same boundary as the roster RPC)
  if not current_role_is('admin') then
    raise exception 'only administrators can access candidate deliberation detail'
      using errcode = '42501';
  end if;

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

revoke all on function get_candidate_deliberation_detail(uuid) from public, anon;
grant execute on function get_candidate_deliberation_detail(uuid) to authenticated;


-- The three candidate-transition RPCs share one core (migration 055), which
-- also records who made each change in application_events. The actor is a
-- parameter (migration 20260911180000): under the Worker's service key
-- auth.uid() is empty, and every advance and decision would lose its actor.
--
-- Internal, and revoked from every client role — including the service role —
-- so it is reachable only through the entry points below:
--   batch_advance_candidates / batch_set_candidate_status /
--   reset_candidate_stage_status      the caller (auth.uid()), admin check;
--                                     kept until the old Worker is retired
--   *_for_actor                       the Worker, service key only, after
--                                     checking the actor is an admin
--
-- `p_target_stage` null means "leave each row where it is", which is what
-- batch_set_candidate_status needs: a decided candidate sitting at
-- group_showcase moves to 'decision', everyone else stays put. A non-null target
-- is applied to every row, mapped through cohort_stage() so that 'final_round'
-- lands on the 'group_showcase' cohort.
create or replace function apply_candidate_transition(
  p_app_ids      uuid[],
  p_target_stage stage,
  p_status       application_status,
  p_note         text,
  p_actor        uuid
)
returns integer
-- INVOKER: reached through the definer entry points it runs as the table owner;
-- called directly by a client it runs with that client's own rights.
language plpgsql security invoker set search_path = public as $$
declare
  v_actor   uuid    := p_actor;
  v_target  stage   := cohort_stage(p_target_stage);
  v_decided boolean := p_status in ('accepted', 'rejected');
  v_count   integer;
begin
  if p_app_ids is null or array_length(p_app_ids, 1) is null then
    return 0;
  end if;

  -- The self-join reads `prev` from the statement snapshot, so it carries the
  -- pre-update stage/status into application_events while `a.*` in RETURNING
  -- carries the post-update values.
  with moved as (
    update applications a
    set stage = case
                  when v_target is not null                        then v_target
                  when v_decided and prev.stage = 'group_showcase' then 'decision'::stage
                  else prev.stage
                end,
        status     = p_status,
        updated_at = now()
    from applications prev
    where prev.id = a.id
      and a.id = any(p_app_ids)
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

revoke all on function apply_candidate_transition(uuid[], stage, application_status, text, uuid)
  from public, anon, authenticated, service_role;

comment on function apply_candidate_transition(uuid[], stage, application_status, text, uuid) is
  'Internal core shared by the candidate-transition entry points; records p_actor in application_events. Not granted to any client role.';


create or replace function batch_advance_candidates(
  p_app_ids      uuid[],
  p_target_stage stage
)
returns integer
language plpgsql security definer set search_path = public as $$
begin
  if not current_role_is('admin') then
    raise exception 'only administrators can batch advance candidates'
      using errcode = '42501';
  end if;

  return apply_candidate_transition(
    p_app_ids,
    p_target_stage,
    'in_progress',
    'Deliberation RPC: batch advanced to ' || cohort_stage(p_target_stage)::text,
    auth.uid()
  );
end;
$$;

revoke all on function batch_advance_candidates(uuid[], stage) from public, anon;
grant execute on function batch_advance_candidates(uuid[], stage) to authenticated;

create or replace function batch_advance_candidates_for_actor(
  p_app_ids      uuid[],
  p_target_stage stage,
  p_actor        uuid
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
    p_actor
  );
end;
$$;

revoke all on function batch_advance_candidates_for_actor(uuid[], stage, uuid) from public, anon, authenticated;
grant execute on function batch_advance_candidates_for_actor(uuid[], stage, uuid) to service_role;


create or replace function batch_set_candidate_status(
  p_app_ids uuid[],
  p_status  application_status,
  p_note    text default null
)
returns integer
language plpgsql security definer set search_path = public as $$
begin
  if not current_role_is('admin') then
    raise exception 'only administrators can modify candidate status in batch'
      using errcode = '42501';
  end if;

  return apply_candidate_transition(
    p_app_ids,
    null,
    p_status,
    coalesce(p_note, 'Deliberation RPC: status set to ' || p_status::text),
    auth.uid()
  );
end;
$$;

revoke all on function batch_set_candidate_status(uuid[], application_status, text) from public, anon;
grant execute on function batch_set_candidate_status(uuid[], application_status, text) to authenticated;

create or replace function batch_set_candidate_status_for_actor(
  p_app_ids uuid[],
  p_status  application_status,
  p_note    text,
  p_actor   uuid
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
    p_actor
  );
end;
$$;

revoke all on function batch_set_candidate_status_for_actor(uuid[], application_status, text, uuid) from public, anon, authenticated;
grant execute on function batch_set_candidate_status_for_actor(uuid[], application_status, text, uuid) to service_role;


create or replace function reset_candidate_stage_status(
  p_app_id uuid,
  p_stage  stage
)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not current_role_is('admin') then
    raise exception 'only administrators can reset candidate status'
      using errcode = '42501';
  end if;

  -- False when the id matched no application, as before.
  return apply_candidate_transition(
    array[p_app_id],
    p_stage,
    'in_progress',
    'Deliberation RPC: reset to ' || cohort_stage(p_stage)::text || ' in_progress',
    auth.uid()
  ) > 0;
end;
$$;

revoke all on function reset_candidate_stage_status(uuid, stage) from public, anon;
grant execute on function reset_candidate_stage_status(uuid, stage) to authenticated;

create or replace function reset_candidate_stage_status_for_actor(
  p_app_id uuid,
  p_stage  stage,
  p_actor  uuid
)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'reset_candidate_stage_status_for_actor is callable only by the service role' using errcode = '42501';
  end if;

  -- False when the id matched no application.
  return apply_candidate_transition(
    array[p_app_id],
    p_stage,
    'in_progress',
    'Deliberation RPC: reset to ' || cohort_stage(p_stage)::text || ' in_progress',
    p_actor
  ) > 0;
end;
$$;

revoke all on function reset_candidate_stage_status_for_actor(uuid, stage, uuid) from public, anon, authenticated;
grant execute on function reset_candidate_stage_status_for_actor(uuid, stage, uuid) to service_role;

-- Foreign Key B-Tree Indexes (Performance & Integrity)
create index if not exists idx_pnm_group_hosts_member on pnm_group_hosts(member_id);
create index if not exists idx_round_attendance_checked_in_by on round_attendance(checked_in_by);
create index if not exists idx_application_events_actor on application_events(actor_id);
create index if not exists idx_staff_allowlist_invited_by on staff_allowlist(invited_by);
create index if not exists idx_pairwise_comparisons_winner on pairwise_comparisons(winner_application_id);
create index if not exists idx_application_responses_question on application_responses(question_id);

-- ---------------------------------------------------------------------------
-- Applicant Portal Self-Service Actions (Migration 029)
-- ---------------------------------------------------------------------------

create or replace function withdraw_my_application(
  p_cycle uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_app_id uuid;
  v_from_stage stage;
  v_from_status application_status;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  select id, stage, status
  into v_app_id, v_from_stage, v_from_status
  from applications
  where cycle_id = p_cycle and applicant_id = auth.uid();

  if v_app_id is null then
    raise exception 'application not found for this cycle' using errcode = 'P0002';
  end if;

  if v_from_status = 'withdrawn' then
    return jsonb_build_object('ok', true, 'application_id', v_app_id, 'status', 'withdrawn', 'already_withdrawn', true);
  end if;

  update applications
  set status = 'withdrawn',
      updated_at = now()
  where id = v_app_id;

  insert into application_events (
    application_id,
    actor_id,
    from_stage,
    to_stage,
    from_status,
    to_status,
    note
  ) values (
    v_app_id,
    auth.uid(),
    v_from_stage,
    v_from_stage,
    v_from_status,
    'withdrawn',
    coalesce(nullif(trim(p_reason), ''), 'Application withdrawn by candidate')
  );

  return jsonb_build_object(
    'ok', true,
    'application_id', v_app_id,
    'status', 'withdrawn'
  );
end;
$$;

grant execute on function withdraw_my_application(uuid, text) to authenticated;

create or replace function update_my_contact_info(
  p_application uuid,
  p_email citext,
  p_phone text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_applicant_id uuid;
  v_status application_status;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  select applicant_id, status
  into v_applicant_id, v_status
  from applications
  where id = p_application;

  if v_applicant_id is null then
    raise exception 'application not found' using errcode = 'P0002';
  end if;

  if v_applicant_id <> auth.uid() and not current_role_is('admin') then
    raise exception 'unauthorized' using errcode = '42501';
  end if;

  if v_status = 'withdrawn' then
    raise exception 'cannot update withdrawn application' using errcode = '42501';
  end if;

  if p_email is null or length(trim(p_email)) = 0 then
    raise exception 'email is required' using errcode = '23514';
  end if;

  update applications
  set email = trim(p_email)::citext,
      phone = nullif(trim(p_phone), ''),
      updated_at = now()
  where id = p_application;

  return jsonb_build_object(
    'ok', true,
    'application_id', p_application,
    'email', p_email,
    'phone', p_phone
  );
end;
$$;

grant execute on function update_my_contact_info(uuid, citext, text) to authenticated;

-- Migration 032: Applicant Account Deletion RPC
-- Storage blobs are NOT deleted here: Supabase rejects direct DML on the storage
-- tables (42501), and an applicant lacks RLS permission to remove their own
-- submitted resume through the Storage API. So this returns the paths in
-- `storage_paths` and the caller (the Worker's DELETE /api/account) removes the
-- bytes with the service role. See db/migrations/041.
create or replace function delete_my_account()
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_role    role;
  v_paths   text[];
begin
  if v_user_id is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  -- 1. Security check: only applicants may self-delete
  select role into v_role from public.users where id = v_user_id;
  if v_role is distinct from 'applicant' then
    raise exception 'staff accounts cannot be self-deleted via applicant portal' using errcode = '42501';
  end if;

  -- 2. Gather the applicant's document storage paths before their rows cascade
  --    away; the caller removes the bytes through the Storage API.
  select coalesce(array_agg(d.storage_path), '{}')
    into v_paths
    from documents d
    join applications a on a.id = d.application_id
   where a.applicant_id = v_user_id;

  -- 3. Delete from public.users (Cascades to applications, responses, demographics, documents, etc.)
  delete from public.users where id = v_user_id;

  -- 4. Delete Supabase Auth record
  delete from auth.users where id = v_user_id;

  return jsonb_build_object(
    'ok', true,
    'deleted_user_id', v_user_id,
    'storage_paths', to_jsonb(v_paths)
  );
end;
$$;

grant execute on function delete_my_account() to authenticated;

-- Account self-deletion for the Worker, which calls it with the service key
-- after establishing that the signed-in actor is this applicant. Service role
-- only — by grant and in the body, because it deletes whatever account it is
-- handed. See migration 20260911140000. Supersedes delete_my_account() above,
-- which stays until the old Worker is retired.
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

  -- Cascades to applications, responses, demographics, documents, ...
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

-- ---------------------------------------------------------------------------
-- Backend service role (Slice 1.5 — see db/migrations/034_backend_auth_context.sql)
-- ---------------------------------------------------------------------------
-- The backend connects as this dedicated login role. It is NOT the table
-- owner, is NOBYPASSRLS (RLS always applies), and NOINHERIT (holds no privileges
-- of its own) — per request it does `SET LOCAL ROLE authenticated` with the
-- verified JWT claims, exactly like PostgREST's authenticator. Every backend write
-- is therefore subject to the same RLS policies and stage/status triggers as a
-- browser-authenticated user.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'app_backend') then
    create role app_backend login noinherit nobypassrls;
  else
    alter role app_backend noinherit nobypassrls;
  end if;
end$$;

grant authenticated to app_backend;
grant usage on schema public to app_backend;
-- CONNECT is database-specific; grant at deploy time:
--   grant connect on database <database> to app_backend;
-- and set a password: ALTER ROLE app_backend PASSWORD '...';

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

-- Admin-managed: templates are edited only through admin-gated Worker routes.
create policy email_templates_admin_all on email_templates for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

-- ---------------------------------------------------------------------------
-- Supabase Custom Access Token Hook
-- ---------------------------------------------------------------------------

create or replace function public.custom_access_token_hook(event jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
  declare
    claims jsonb;
    user_role public.role;
  begin
    -- Fetch the user role from the public.users table
    select role into user_role from public.users where id = (event->>'user_id')::uuid;
    claims := event->'claims';

    if claims->'app_metadata' is null then
      claims := jsonb_set(claims, '{app_metadata}', '{}'::jsonb);
    end if;

    if user_role is not null then
      -- Inject the role into app_metadata
      claims := jsonb_set(claims, '{app_metadata, user_role}', to_jsonb(user_role::text));
    else
      claims := jsonb_set(claims, '{app_metadata, user_role}', '"applicant"');
    end if;

    event := jsonb_set(event, '{claims}', claims);
    return event;
  end;
$$;

-- Grant permissions for Supabase Auth to execute the hook
grant usage on schema public to supabase_auth_admin;
grant execute on function public.custom_access_token_hook to supabase_auth_admin;
revoke execute on function public.custom_access_token_hook from authenticated, anon, public;

-- ---------------------------------------------------------------------------
-- Storage buckets and their policies
-- ---------------------------------------------------------------------------
--
-- Supabase checks access twice for a stored file: once on the metadata row
-- (public.documents, above) and again on storage.objects for the bytes. These
-- are the storage half. Each policy is copied from the migration that last
-- defined it, so a fresh build carries the same file protection as production:
--   documents_bucket_delete                  013
--   documents_bucket_read / insert / update  030
--   avatars_bucket_*                         20260908140000
-- Both buckets are private: every read goes through a signed URL.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'documents',
  'documents',
  false,
  10485760,
  array['application/pdf', 'image/png', 'image/jpeg']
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

-- Documents: path is {application_id or owner uid}/{kind}.{ext}.
drop policy if exists documents_bucket_read on storage.objects;
create policy documents_bucket_read on storage.objects for select
  using (
    bucket_id = 'documents'
    and (
      public.current_role_is('admin')
      or split_part(name, '/', 1)::uuid = auth.uid()
      or exists (
        select 1
        from public.documents d
        left join public.applications a on a.id = d.application_id
        where d.storage_path = storage.objects.name
          and (
            (public.current_role_is('member') and d.kind = 'name_blocked_resume')
            or a.applicant_id = auth.uid()
          )
      )
    )
  );

drop policy if exists documents_bucket_insert on storage.objects;
create policy documents_bucket_insert on storage.objects for insert
  with check (
    bucket_id = 'documents'
    and name ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/(resume|name_blocked_resume|headshot)\.(pdf|png|jpg|jpeg|webp)$'
    and (
      public.current_role_is('admin')
      or split_part(name, '/', 1)::uuid = auth.uid()
      or exists (
        select 1 from public.applications a
        join public.cycles c on c.id = a.cycle_id
        where a.id = split_part(name, '/', 1)::uuid
          and a.applicant_id = auth.uid()
          and (c.applications_close_at is null or now() <= c.applications_close_at)
      )
    )
  );

drop policy if exists documents_bucket_update on storage.objects;
create policy documents_bucket_update on storage.objects for update
  using (
    bucket_id = 'documents'
    and name ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/(resume|name_blocked_resume|headshot)\.(pdf|png|jpg|jpeg|webp)$'
    and (
      public.current_role_is('admin')
      or split_part(name, '/', 1)::uuid = auth.uid()
      or exists (
        select 1 from public.applications a
        join public.cycles c on c.id = a.cycle_id
        where a.id = split_part(name, '/', 1)::uuid
          and a.applicant_id = auth.uid()
          and (c.applications_close_at is null or now() <= c.applications_close_at)
      )
    )
  );

drop policy if exists documents_bucket_delete on storage.objects;
create policy documents_bucket_delete on storage.objects for delete
  using (
    bucket_id = 'documents'
    and name ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/(resume|name_blocked_resume|headshot)\.(pdf|png|jpg|jpeg)$'
    and (
      public.current_role_is('admin')
      or exists (
        select 1 from public.applications a
        where a.id = split_part(name, '/', 1)::uuid
          and a.applicant_id = auth.uid()
          and a.submitted_at is null
      )
    )
  );

-- Avatars: any active staff member reads; each writes only staff/{own id}.{ext}.
-- Split into insert/update/delete rather than `for all`, so the write predicate
-- is never OR-ed into the read policy.
drop policy if exists avatars_bucket_read on storage.objects;
create policy avatars_bucket_read on storage.objects for select
  using (bucket_id = 'avatars' and public.is_staff());

drop policy if exists avatars_bucket_insert on storage.objects;
create policy avatars_bucket_insert on storage.objects for insert
  with check (
    bucket_id = 'avatars'
    and name ~ '^staff/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.(png|jpg|jpeg|webp)$'
    and public.is_staff()
    and split_part(split_part(name, '/', 2), '.', 1)::uuid = auth.uid()
  );

drop policy if exists avatars_bucket_update on storage.objects;
create policy avatars_bucket_update on storage.objects for update
  using (
    bucket_id = 'avatars'
    and name ~ '^staff/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.(png|jpg|jpeg|webp)$'
    and public.is_staff()
    and split_part(split_part(name, '/', 2), '.', 1)::uuid = auth.uid()
  )
  with check (
    bucket_id = 'avatars'
    and name ~ '^staff/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.(png|jpg|jpeg|webp)$'
    and public.is_staff()
    and split_part(split_part(name, '/', 2), '.', 1)::uuid = auth.uid()
  );

drop policy if exists avatars_bucket_delete on storage.objects;
create policy avatars_bucket_delete on storage.objects for delete
  using (
    bucket_id = 'avatars'
    and name ~ '^staff/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.(png|jpg|jpeg|webp)$'
    and public.is_staff()
    and split_part(split_part(name, '/', 2), '.', 1)::uuid = auth.uid()
  );
