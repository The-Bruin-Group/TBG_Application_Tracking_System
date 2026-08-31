-- The Bruin Group — Applicant Tracking System
-- Postgres / Supabase schema.
--
-- Enum values are spelled exactly as the TypeScript union types in
-- client/src/types/index.ts, so a Pydantic model can sit between them without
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
create type gpa_type          as enum ('high_school', 'college');
create type hear_about        as enum ('friend', 'tbg_event', 'eaf', 'social_media', 'other');
create type season            as enum ('fall', 'winter', 'spring');

-- One row per file an applicant uploads. `name_blocked_resume` is the only
-- document a name-blind reviewer is ever allowed to fetch.
create type document_kind     as enum ('resume', 'name_blocked_resume', 'headshot');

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
  full_name   text generated always as (first_name || ' ' || last_name) stored,
  email       citext not null unique,
  role        role not null default 'applicant',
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
  if (new.role is distinct from old.role or new.is_active is distinct from old.is_active) then
    if not current_role_is('admin') and auth.uid() is not null then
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
  if not current_role_is('admin') and auth.uid() is not null then
    if new.role is distinct from 'applicant' then
      new.role := 'applicant';
    end if;
  end if;
  return new;
end;
$$;

create trigger users_insert_protection before insert on users
  for each row execute function protect_users_insert();

-- Supabase writes signups to auth.users, which nothing else can reference.
-- Without this mirror, a new signup has no public.users row and every foreign
-- key that points at it fails. Name fields come from the signup metadata; the
-- role always starts as 'applicant' and is raised by an admin from the team
-- screen, so signing up can never make you staff.
create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.users (id, first_name, last_name, email)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'first_name', ''),
    coalesce(new.raw_user_meta_data ->> 'last_name', ''),
    new.email
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function handle_new_user();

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
  applications_open_at  timestamptz not null,
  applications_close_at timestamptz not null,
  round_started_at      timestamptz,
  round_ends_at         timestamptz,
  decisions_release_at  timestamptz,
  target_class_size     smallint not null check (target_class_size > 0),
  is_active             boolean not null default false,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (season, year)
);

-- Exactly one cycle can be the live one at a time.
create unique index cycles_single_active_idx on cycles ((true)) where is_active;

create trigger cycles_updated_at before update on cycles
  for each row execute function set_updated_at();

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

  grad_year           smallint not null,
  standing            standing not null,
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

create trigger applications_updated_at before update on applications
  for each row execute function set_updated_at();

-- Ensures non-admins cannot modify application stage, status, pool, or cycle_id.
-- Fail-closed: a null principal is treated as most-restrictive (non-admin), so the
-- invariant holds for every RLS-subject writer including the impersonating backend
-- (see db/migrations/034). Admins (auth.uid() -> admin) still pass.
create or replace function protect_application_stage_status() returns trigger
language plpgsql security definer set search_path = public as $$
begin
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

-- Fail-closed (see protect_application_stage_status above): a null principal is
-- coerced to the default stage/status just like any non-admin writer.
create or replace function protect_application_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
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
  question_id    uuid not null references questions(id) on delete restrict,
  answer         text not null default '',
  word_count     integer not null default 0,
  updated_at     timestamptz not null default now(),
  primary key (application_id, question_id)
);

create or replace function compute_word_count()
returns trigger as $$
begin
    if new.answer is null or btrim(new.answer) = '' then
        new.word_count := 0;
    else
        new.word_count := coalesce(array_length(regexp_split_to_array(btrim(new.answer), '\s+'), 1), 0);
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
  storage_path   text not null,
  filename       text not null,
  content_type   text not null,
  byte_size      integer not null check (byte_size > 0),
  uploaded_at    timestamptz not null default now(),
  unique (application_id, kind)
);

create index documents_application_idx on documents (application_id);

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

-- A staff member's written endorsement of one candidate. Each staff member gets
-- exactly one referral per cycle (the unique constraint below); surfaced on the
-- Applicants screen during the application round. See migration 018.
create table referrals (
  id             uuid primary key default gen_random_uuid(),
  cycle_id       uuid not null references cycles(id) on delete cascade,
  application_id uuid not null references applications(id) on delete cascade,
  author_id      uuid not null references users(id) on delete cascade,
  body           text not null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (cycle_id, author_id),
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

-- Rankings are not a table. The Bradley-Terry fit is cheap at this pool size
-- and stale rankings are worse than none, so compute it on read in the API.
-- Promote it to a materialized view only if the comparison count makes that hurt.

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
  select capacity into cap from pnm_groups where id = new.group_id;
  select count(*) into n from pnm_group_members where group_id = new.group_id;
  if n >= cap then
    raise exception 'group % is full (capacity %)', new.group_id, cap;
  end if;
  return new;
end;
$$;

create trigger pnm_group_members_capacity before insert on pnm_group_members
  for each row execute function check_group_capacity();

-- The coffee chat form: PNMs are required to pick TBG members. Stored as ranked
-- preferences so the assigner can honor them; `rank` is 1-based.
--
-- OPEN QUESTION — see db/README.md. This models the picks as preferences that
-- influence which member hosts a PNM's group. If the picks are meant to be
-- collected but ignored (groups fully random), this table is still the right
-- place to keep them, and the assigner just doesn't read it.
create table coffee_chat_preferences (
  application_id uuid not null references applications(id) on delete cascade,
  member_id      uuid not null references users(id) on delete cascade,
  rank           smallint not null check (rank > 0),
  created_at     timestamptz not null default now(),
  primary key (application_id, member_id),
  unique (application_id, rank)
);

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
begin
  if not current_role_is('admin') then
    raise exception 'only admins can generate PNM groups';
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

create or replace function claim_pnm_group_reviews(p_group uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  group_stage stage;
  group_cycle uuid;
  assigned_n integer;
begin
  if not is_staff() then
    raise exception 'only staff can claim PNM groups';
  end if;

  select stage, cycle_id into group_stage, group_cycle
  from pnm_groups
  where id = p_group;

  if group_stage is null then
    raise exception 'group not found';
  end if;

  -- Move the reviewer's active host presence to the new group for this round
  delete from pnm_group_hosts
  where member_id = auth.uid()
    and group_id in (
      select id from pnm_groups
      where cycle_id = group_cycle
        and stage = group_stage
    );

  insert into pnm_group_hosts (group_id, member_id)
  values (p_group, auth.uid())
  on conflict do nothing;

  -- Ensure review assignments exist for this group's applicants
  insert into review_assignments (application_id, reviewer_id, stage)
  select application_id, auth.uid(), group_stage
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

-- ---------------------------------------------------------------------------
-- Final round scheduling (1:1, so slots rather than groups)
-- ---------------------------------------------------------------------------

create table interview_slots (
  id             uuid primary key default gen_random_uuid(),
  cycle_id       uuid not null references cycles(id) on delete cascade,
  application_id uuid references applications(id) on delete cascade,
  stage          stage not null,
  scheduled_at   timestamptz not null,
  duration_mins  smallint not null default 30 check (duration_mins > 0),
  location       text not null,
  created_at     timestamptz not null default now(),
  unique (application_id, stage)
);

create index interview_slots_time_idx on interview_slots (cycle_id, stage, scheduled_at);

create table interview_slot_interviewers (
  slot_id uuid not null references interview_slots(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  primary key (slot_id, user_id)
);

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

create or replace function prevent_audit_mutation()
returns trigger as $$
begin
    raise exception 'application_events is append-only';
end;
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
create or replace function current_role_is(target role) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from users
    where id = auth.uid() and role = target and is_active
  );
$$;

create or replace function is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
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
alter table coffee_chat_preferences     enable row level security;
alter table interview_slots             enable row level security;
alter table interview_slot_interviewers enable row level security;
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
-- candidate" view); each writes/edits/deletes only their own, and the unique
-- (cycle_id, author_id) constraint caps that at one per cycle. Admins moderate.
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

-- A PNM fills in their own member picks; admins read them to run the assigner.
create policy coffee_chat_preferences_own on coffee_chat_preferences for all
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

create policy coffee_chat_preferences_admin_read on coffee_chat_preferences for select
  using (current_role_is('admin'));

create policy interview_slots_read on interview_slots for select
  using (
    is_staff()
    or exists (
      select 1 from applications a
      where a.id = application_id and a.applicant_id = auth.uid()
    )
  );

create policy interview_slots_admin_write on interview_slots for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));

create policy interview_slot_interviewers_read on interview_slot_interviewers for select
  using (
    is_staff()
    or exists (
      select 1
      from interview_slots s
      join applications a on a.id = s.application_id
      where s.id = slot_id and a.applicant_id = auth.uid()
    )
  );

create policy interview_slot_interviewers_admin_write on interview_slot_interviewers for all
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

-- Members have no SELECT policy on `applications`; they read this instead.
-- Owned by the migration role, so it bypasses RLS and does its own access
-- control — which is what lets it mask columns, something RLS cannot do.
-- security_barrier stops a hand-written predicate from leaking a masked value.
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
  -- Stable pseudonym, derived from the id, so two reviewers discussing
  -- "Candidate 4F2A" mean the same person.
  'Candidate ' || upper(right(a.id::text, 4)) as display_code,
  case when reviewer_may_see_names() then a.first_name end as first_name,
  case when reviewer_may_see_names() then a.last_name  end as last_name,
  case when reviewer_may_see_names() then a.full_name  end as full_name,
  case when reviewer_may_see_names() then a.email      end as email,
  case when reviewer_may_see_names() then a.phone      end as phone,
  reviewer_may_see_names() as names_visible
from applications a
where is_staff();

comment on view reviewer_applications is
  'Reviewer-facing applications. Identifying columns are null during the resume round.';

grant select on reviewer_applications to authenticated;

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
  full_name  text,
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

create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  allowed_role role;
  first_name   text := coalesce(new.raw_user_meta_data ->> 'first_name', '');
  last_name    text := coalesce(new.raw_user_meta_data ->> 'last_name', '');
begin
  -- Staff roles come only from the allowlist. Anything a client puts in the
  -- signup metadata is ignored, so `role: 'admin'` in a crafted request does
  -- nothing.
  select a.role into allowed_role
  from staff_allowlist a
  where a.email = new.email;

  -- Fall back to the allowlist's name if the signup form did not collect one.
  if first_name = '' and allowed_role is not null then
    select split_part(coalesce(a.full_name, ''), ' ', 1),
           nullif(substr(coalesce(a.full_name, ''), strpos(coalesce(a.full_name, ''), ' ') + 1), '')
      into first_name, last_name
    from staff_allowlist a where a.email = new.email;
  end if;

  insert into public.users (id, first_name, last_name, email, role)
  values (
    new.id,
    coalesce(nullif(first_name, ''), split_part(new.email, '@', 1)),
    coalesce(nullif(last_name, ''), ''),
    new.email,
    coalesce(allowed_role, 'applicant')
  )
  on conflict (id) do nothing;

  if allowed_role is not null then
    update staff_allowlist set claimed_at = now() where email = new.email;
  end if;

  -- An application imported from the spreadsheet has no account attached. When
  -- its owner signs up with the same address, hand it over. Supabase's email
  -- confirmation is what makes this safe — see db/README.md.
  update applications
     set applicant_id = new.id
   where applicant_id is null
     and lower(email) = lower(new.email::text)
     and cycle_id = (select id from cycles where is_active limit 1);

  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Spreadsheet import
-- ---------------------------------------------------------------------------

-- Takes an array of row objects keyed by the application's own column names.
-- Validates everything first and writes nothing unless every row passes, so a
-- mis-mapped column cannot leave a half-imported cohort behind.
--
-- Returns { ok, created, updated, dry_run, errors: [{ row, field, message }] }.
create or replace function import_applications(rows jsonb, dry_run boolean default true)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  target_cycle uuid;
  r            jsonb;
  idx          integer := 0;
  errors       jsonb := '[]'::jsonb;
  created      integer := 0;
  updated      integer := 0;
  email_seen   text[] := '{}';
  v_email      text;
  v_grad       integer;
  v_gpa        numeric;
  existing     uuid;
  app_id       uuid;
  q            record;
  answer       text;
begin
  if not current_role_is('admin') then
    raise exception 'only an admin may import applications' using errcode = '42501';
  end if;

  select id into target_cycle from cycles where is_active limit 1;
  if target_cycle is null then
    raise exception 'no active cycle to import into' using errcode = '22000';
  end if;

  if jsonb_typeof(rows) <> 'array' then
    raise exception 'rows must be a json array' using errcode = '22000';
  end if;

  -- ---- pass 1: validate ---------------------------------------------------
  for r in select * from jsonb_array_elements(rows) loop
    idx := idx + 1;

    v_email := lower(trim(coalesce(r ->> 'email', '')));
    if v_email = '' then
      errors := errors || jsonb_build_object('row', idx, 'field', 'email', 'message', 'Email is required');
    elsif v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
      errors := errors || jsonb_build_object('row', idx, 'field', 'email', 'message', format('"%s" is not an email address', v_email));
    elsif v_email = any(email_seen) then
      errors := errors || jsonb_build_object('row', idx, 'field', 'email', 'message', format('"%s" appears more than once in this file', v_email));
    else
      email_seen := email_seen || v_email;
    end if;

    if coalesce(trim(r ->> 'first_name'), '') = '' then
      errors := errors || jsonb_build_object('row', idx, 'field', 'first_name', 'message', 'First name is required');
    end if;
    if coalesce(trim(r ->> 'last_name'), '') = '' then
      errors := errors || jsonb_build_object('row', idx, 'field', 'last_name', 'message', 'Last name is required');
    end if;

    begin
      v_grad := (r ->> 'grad_year')::integer;
      if v_grad < 2000 or v_grad > 2100 then
        errors := errors || jsonb_build_object('row', idx, 'field', 'grad_year', 'message', format('"%s" is not a graduation year', r ->> 'grad_year'));
      end if;
    exception when others then
      errors := errors || jsonb_build_object('row', idx, 'field', 'grad_year', 'message', format('"%s" is not a number', coalesce(r ->> 'grad_year', '')));
    end;

    begin
      v_gpa := (r ->> 'gpa')::numeric;
      if v_gpa < 0 or v_gpa > 4.3 then
        errors := errors || jsonb_build_object('row', idx, 'field', 'gpa', 'message', format('GPA %s is outside 0.00-4.30', v_gpa));
      end if;
    exception when others then
      errors := errors || jsonb_build_object('row', idx, 'field', 'gpa', 'message', format('"%s" is not a number', coalesce(r ->> 'gpa', '')));
    end;

    if coalesce(trim(r ->> 'majors'), '') = '' then
      errors := errors || jsonb_build_object('row', idx, 'field', 'majors', 'message', 'Major is required');
    end if;

    if (r ->> 'standing') is not null
       and (r ->> 'standing') not in ('freshman', 'sophomore', 'junior', 'senior') then
      errors := errors || jsonb_build_object('row', idx, 'field', 'standing', 'message', format('"%s" is not a standing', r ->> 'standing'));
    end if;
  end loop;

  if jsonb_array_length(errors) > 0 then
    return jsonb_build_object('ok', false, 'dry_run', dry_run, 'created', 0, 'updated', 0, 'errors', errors);
  end if;

  -- ---- count what would happen, for the preview ---------------------------
  for r in select * from jsonb_array_elements(rows) loop
    v_email := lower(trim(r ->> 'email'));
    if exists (select 1 from applications a where a.cycle_id = target_cycle and lower(a.email) = v_email) then
      updated := updated + 1;
    else
      created := created + 1;
    end if;
  end loop;

  if dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'created', created, 'updated', updated, 'errors', '[]'::jsonb);
  end if;

  -- ---- pass 2: write ------------------------------------------------------
  for r in select * from jsonb_array_elements(rows) loop
    v_email := lower(trim(r ->> 'email'));
    v_grad  := (r ->> 'grad_year')::integer;

    select a.id into existing
    from applications a
    where a.cycle_id = target_cycle and lower(a.email) = v_email;

    insert into applications (
      id, cycle_id, applicant_id, first_name, middle_name, last_name, email, phone,
      grad_year, standing, pool, majors, minor, gpa, gpa_type, hear_about,
      stage, status, submitted_at
    ) values (
      coalesce(existing, gen_random_uuid()),
      target_cycle,
      (select u.id from users u where u.email = v_email),
      trim(r ->> 'first_name'),
      nullif(trim(coalesce(r ->> 'middle_name', '')), ''),
      trim(r ->> 'last_name'),
      v_email,
      nullif(trim(coalesce(r ->> 'phone', '')), ''),
      v_grad,
      coalesce((r ->> 'standing')::standing,
               case
                 when v_grad - extract(year from now())::int >= 4 then 'freshman'::standing
                 when v_grad - extract(year from now())::int = 3 then 'sophomore'::standing
                 when v_grad - extract(year from now())::int = 2 then 'junior'::standing
                 else 'senior'::standing
               end),
      case when v_grad >= extract(year from now())::int + 4 then 'freshman'::applicant_pool
           else 'sophomore_plus'::applicant_pool end,
      trim(r ->> 'majors'),
      nullif(trim(coalesce(r ->> 'minor', '')), ''),
      (r ->> 'gpa')::numeric,
      coalesce((r ->> 'gpa_type')::gpa_type, 'college'::gpa_type),
      '{}'::hear_about[],
      'application'::stage,
      'in_progress'::application_status,
      coalesce((r ->> 'submitted_at')::timestamptz, now())
    )
    on conflict (id) do update set
      first_name  = excluded.first_name,
      middle_name = excluded.middle_name,
      last_name   = excluded.last_name,
      phone       = excluded.phone,
      grad_year   = excluded.grad_year,
      standing    = excluded.standing,
      pool        = excluded.pool,
      majors      = excluded.majors,
      minor       = excluded.minor,
      gpa         = excluded.gpa,
      gpa_type    = excluded.gpa_type
    returning id into app_id;

    -- Written answers, keyed by question. A blank cell clears nothing; it just
    -- is not written, so a partial re-import cannot wipe an essay.
    for q in select id, key from questions where cycle_id = target_cycle loop
      answer := trim(coalesce(r ->> q.key, ''));
      continue when answer = '';

      insert into application_responses (application_id, question_id, answer, word_count)
      values (app_id, q.id, answer, array_length(regexp_split_to_array(answer, '\s+'), 1))
      on conflict (application_id, question_id) do update set
        answer = excluded.answer,
        word_count = excluded.word_count,
        updated_at = now();
    end loop;
  end loop;

  return jsonb_build_object('ok', true, 'dry_run', false, 'created', created, 'updated', updated, 'errors', '[]'::jsonb);
end;
$$;

revoke all on function import_applications(jsonb, boolean) from public, anon;
grant execute on function import_applications(jsonb, boolean) to authenticated;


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
  case when (current_role_is('admin') or reviewer_may_see_names(a.cycle_id)) then a.first_name else null end as first_name,
  case when (current_role_is('admin') or reviewer_may_see_names(a.cycle_id)) then a.last_name  else null end as last_name,
  case when (current_role_is('admin') or reviewer_may_see_names(a.cycle_id)) then a.full_name  else null end as full_name,
  case when (current_role_is('admin') or reviewer_may_see_names(a.cycle_id)) then a.email      else null end as email,
  case when (current_role_is('admin') or reviewer_may_see_names(a.cycle_id)) then a.phone      else null end as phone,
  (current_role_is('admin') or reviewer_may_see_names(a.cycle_id)) as names_visible
from applications a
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
    insert into questions (cycle_id, key, position, prompt, help_text, is_scored, is_required, word_limit)
    select new_id, key, position, prompt, help_text, is_scored, is_required, word_limit
    from questions where cycle_id = source;
    get diagnostics copied = row_count;
  end if;

  if copied = 0 then
    insert into questions (cycle_id, key, position, prompt, is_scored, is_required, word_limit) values
      (new_id, 'why_tbg', 0, 'Why The Bruin Group?', true, true, 250),
      (new_id, 'why_consulting', 1, 'Why Consulting?', true, true, 250),
      (new_id, 'fun', 2, 'Tell us something about you that would not show up on a resume.', false, false, 150),
      (new_id, 'additional_comments', 3, 'Anything else you would like us to know?', false, false, 200);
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

-- Hard delete. The FK graph cascades every cycle-scoped row, but two things need
-- doing by hand: storage.objects for the cohort's documents (no FK reaches them),
-- and deleting applications before the cycle so application_responses cascade off
-- before the cycle cascade hits questions (question_id is ON DELETE RESTRICT).
-- The live cycle is refused; close it first. One transaction, so it is all-or-nothing.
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

  -- Gather storage object paths BEFORE any rows are deleted; the FK cascade will
  -- not touch storage.objects, so this is the only chance to find them.
  select coalesce(array_agg(d.storage_path), '{}')
    into v_paths
    from documents d
    join applications a on a.id = d.application_id
   where a.cycle_id = p_cycle;

  delete from storage.objects
   where bucket_id = 'documents' and name = any(v_paths);

  -- Delete applications first so application_responses cascade away before the
  -- cycle cascade reaches questions (question_id is ON DELETE RESTRICT).
  delete from applications where cycle_id = p_cycle;

  -- Cascades questions, referrals, pairwise_comparisons, pnm_groups,
  -- interview_slots, round_categories, rubric_bands (all ON DELETE CASCADE).
  delete from cycles where id = p_cycle;

  return jsonb_build_object('id', p_cycle, 'deleted', true);
end;
$$;

revoke all on function delete_cycle(uuid) from public, anon;
grant execute on function delete_cycle(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Import into a named cycle
-- ---------------------------------------------------------------------------

-- The two-argument version is dropped rather than kept alongside: leaving both
-- makes a two-argument call ambiguous to PostgREST.
drop function if exists import_applications(jsonb, boolean);

create or replace function import_applications(
  rows jsonb,
  dry_run boolean default true,
  p_cycle uuid default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  target_cycle uuid;
  r            jsonb;
  idx          integer := 0;
  errors       jsonb := '[]'::jsonb;
  created      integer := 0;
  updated      integer := 0;
  email_seen   text[] := '{}';
  v_email      text;
  v_grad       integer;
  v_gpa        numeric;
  existing     uuid;
  app_id       uuid;
  q            record;
  answer       text;
  ref_year     integer;
begin
  if not current_role_is('admin') then
    raise exception 'only an admin may import applications' using errcode = '42501';
  end if;

  target_cycle := coalesce(p_cycle, (select id from cycles where is_active limit 1));
  if target_cycle is null then
    raise exception 'No cycle to import into. Create one first.' using errcode = '22000';
  end if;

  -- Standing and pool are relative to the cycle's own year, not today's date —
  -- otherwise importing last year's roster misclassifies everyone.
  select year into ref_year from cycles where id = target_cycle;

  if jsonb_typeof(rows) <> 'array' then
    raise exception 'rows must be a json array' using errcode = '22000';
  end if;

  for r in select * from jsonb_array_elements(rows) loop
    idx := idx + 1;

    v_email := lower(trim(coalesce(r ->> 'email', '')));
    if v_email = '' then
      errors := errors || jsonb_build_object('row', idx, 'field', 'email', 'message', 'Email is required');
    elsif v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
      errors := errors || jsonb_build_object('row', idx, 'field', 'email', 'message', format('"%s" is not an email address', v_email));
    elsif v_email = any(email_seen) then
      errors := errors || jsonb_build_object('row', idx, 'field', 'email', 'message', format('"%s" appears more than once in this file', v_email));
    else
      email_seen := email_seen || v_email;
    end if;

    if coalesce(trim(r ->> 'first_name'), '') = '' then
      errors := errors || jsonb_build_object('row', idx, 'field', 'first_name', 'message', 'First name is required');
    end if;
    if coalesce(trim(r ->> 'last_name'), '') = '' then
      errors := errors || jsonb_build_object('row', idx, 'field', 'last_name', 'message', 'Last name is required');
    end if;

    begin
      v_grad := (r ->> 'grad_year')::integer;
      if v_grad < 2000 or v_grad > 2100 then
        errors := errors || jsonb_build_object('row', idx, 'field', 'grad_year', 'message', format('"%s" is not a graduation year', r ->> 'grad_year'));
      end if;
    exception when others then
      errors := errors || jsonb_build_object('row', idx, 'field', 'grad_year', 'message', format('"%s" is not a number', coalesce(r ->> 'grad_year', '')));
    end;

    begin
      v_gpa := (r ->> 'gpa')::numeric;
      if v_gpa < 0 or v_gpa > 4.3 then
        errors := errors || jsonb_build_object('row', idx, 'field', 'gpa', 'message', format('GPA %s is outside 0.00-4.30', v_gpa));
      end if;
    exception when others then
      errors := errors || jsonb_build_object('row', idx, 'field', 'gpa', 'message', format('"%s" is not a number', coalesce(r ->> 'gpa', '')));
    end;

    if coalesce(trim(r ->> 'majors'), '') = '' then
      errors := errors || jsonb_build_object('row', idx, 'field', 'majors', 'message', 'Major is required');
    end if;

    if (r ->> 'standing') is not null
       and (r ->> 'standing') not in ('freshman', 'sophomore', 'junior', 'senior') then
      errors := errors || jsonb_build_object('row', idx, 'field', 'standing', 'message', format('"%s" is not a standing', r ->> 'standing'));
    end if;
  end loop;

  if jsonb_array_length(errors) > 0 then
    return jsonb_build_object('ok', false, 'dry_run', dry_run, 'created', 0, 'updated', 0, 'errors', errors);
  end if;

  for r in select * from jsonb_array_elements(rows) loop
    v_email := lower(trim(r ->> 'email'));
    if exists (select 1 from applications a where a.cycle_id = target_cycle and lower(a.email) = v_email) then
      updated := updated + 1;
    else
      created := created + 1;
    end if;
  end loop;

  if dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'created', created, 'updated', updated, 'errors', '[]'::jsonb);
  end if;

  for r in select * from jsonb_array_elements(rows) loop
    v_email := lower(trim(r ->> 'email'));
    v_grad  := (r ->> 'grad_year')::integer;

    select a.id into existing
    from applications a
    where a.cycle_id = target_cycle and lower(a.email) = v_email;

    insert into applications (
      id, cycle_id, applicant_id, first_name, middle_name, last_name, email, phone,
      grad_year, standing, pool, majors, minor, gpa, gpa_type, hear_about,
      stage, status, submitted_at
    ) values (
      coalesce(existing, gen_random_uuid()),
      target_cycle,
      (select u.id from users u where u.email = v_email),
      trim(r ->> 'first_name'),
      nullif(trim(coalesce(r ->> 'middle_name', '')), ''),
      trim(r ->> 'last_name'),
      v_email,
      nullif(trim(coalesce(r ->> 'phone', '')), ''),
      v_grad,
      coalesce((r ->> 'standing')::standing,
               case
                 when v_grad - ref_year >= 4 then 'freshman'::standing
                 when v_grad - ref_year = 3 then 'sophomore'::standing
                 when v_grad - ref_year = 2 then 'junior'::standing
                 else 'senior'::standing
               end),
      case when v_grad - ref_year >= 4 then 'freshman'::applicant_pool
           else 'sophomore_plus'::applicant_pool end,
      trim(r ->> 'majors'),
      nullif(trim(coalesce(r ->> 'minor', '')), ''),
      (r ->> 'gpa')::numeric,
      coalesce((r ->> 'gpa_type')::gpa_type, 'college'::gpa_type),
      '{}'::hear_about[],
      'application'::stage,
      'in_progress'::application_status,
      coalesce((r ->> 'submitted_at')::timestamptz, now())
    )
    on conflict (id) do update set
      first_name  = excluded.first_name,
      middle_name = excluded.middle_name,
      last_name   = excluded.last_name,
      phone       = excluded.phone,
      grad_year   = excluded.grad_year,
      standing    = excluded.standing,
      pool        = excluded.pool,
      majors      = excluded.majors,
      minor       = excluded.minor,
      gpa         = excluded.gpa,
      gpa_type    = excluded.gpa_type
    returning id into app_id;

    for q in select id, key from questions where cycle_id = target_cycle loop
      answer := trim(coalesce(r ->> q.key, ''));
      continue when answer = '';

      insert into application_responses (application_id, question_id, answer, word_count)
      values (app_id, q.id, answer, array_length(regexp_split_to_array(answer, '\s+'), 1))
      on conflict (application_id, question_id) do update set
        answer = excluded.answer,
        word_count = excluded.word_count,
        updated_at = now();
    end loop;
  end loop;

  return jsonb_build_object('ok', true, 'dry_run', false, 'created', created, 'updated', updated, 'errors', '[]'::jsonb);
end;
$$;

revoke all on function import_applications(jsonb, boolean, uuid) from public, anon;
grant execute on function import_applications(jsonb, boolean, uuid) to authenticated;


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
create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  allowed_role role;
  first_name   text := coalesce(new.raw_user_meta_data ->> 'first_name', '');
  last_name    text := coalesce(new.raw_user_meta_data ->> 'last_name', '');
begin
  select a.role into allowed_role
  from staff_allowlist a
  where a.email = new.email;

  -- Belt and braces: the allowlist should never hold an off-domain address, but
  -- if one predates the rule it does not grant anything.
  if allowed_role is not null and not email_domain_allows_staff(new.email::citext) then
    allowed_role := null;
  end if;

  if first_name = '' and allowed_role is not null then
    select split_part(coalesce(a.full_name, ''), ' ', 1),
           nullif(substr(coalesce(a.full_name, ''), strpos(coalesce(a.full_name, ''), ' ') + 1), '')
      into first_name, last_name
    from staff_allowlist a where a.email = new.email;
  end if;

  insert into public.users (id, first_name, last_name, email, role)
  values (
    new.id,
    coalesce(nullif(first_name, ''), split_part(new.email, '@', 1)),
    coalesce(nullif(last_name, ''), ''),
    new.email,
    coalesce(allowed_role, 'applicant')
  )
  on conflict (id) do nothing;

  if allowed_role is not null then
    update staff_allowlist set claimed_at = now() where email = new.email;
  end if;

  update applications
     set applicant_id = new.id
   where applicant_id is null
     and lower(email) = lower(new.email::text)
     and cycle_id = (select id from cycles where is_active limit 1);

  return new;
end;
$$;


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
    ('coffee_chat',    'cc_motivation',      'Motivation & fit',        0),
    ('coffee_chat',    'cc_communication',   'Communication',           1),
    ('coffee_chat',    'cc_curiosity',       'Curiosity & questions',   2),
    ('group_showcase', 'gi_collaboration',   'Collaboration',           0),
    ('group_showcase', 'gi_problem_solving', 'Problem-solving',         1),
    ('group_showcase', 'gi_communication',   'Communication',           2),
    ('group_showcase', 'gi_leadership',      'Leadership',              3),
    ('final_round',    'fi_structure',       'Structure',               0),
    ('final_round',    'fi_analysis',        'Analysis',                1),
    ('final_round',    'fi_business',        'Business sense',          2),
    ('final_round',    'fi_communication',   'Communication',           3),
    ('decision',       'fi_structure',       'Structure',               0),
    ('decision',       'fi_analysis',        'Analysis',                1),
    ('decision',       'fi_business',        'Business sense',          2),
    ('decision',       'fi_communication',   'Communication',           3)
  ) as v(stage, key, label, position)
  on conflict do nothing;

  insert into rubric_bands (cycle_id, stage, category_key, score, title, detail)
  select p_cycle, v.stage::stage, v.category_key, v.score, v.title, v.detail
  from (values
    -- Resume screen, resume itself
    ('application','resume',5,'Exceptional','Multiple roles they clearly owned, each with a number attached. Would be a strong candidate anywhere.'),
    ('application','resume',4,'Strong','Real responsibility somewhere — a lead role, an internship with output, or something they built and shipped.'),
    ('application','resume',3,'Solid','Involved and consistent, but the impact is described rather than measured.'),
    ('application','resume',2,'Thin','Membership without responsibility. Titles with no work behind them.'),
    ('application','resume',1,'No signal','Little to evaluate, or nothing beyond coursework.'),
    -- Resume screen, written answers
    ('application',null,5,'Exceptional','Specific, self-aware, and reasoned. Tells you something the resume could not.'),
    ('application',null,4,'Strong','Concrete example with a clear why. Answers the prompt that was asked.'),
    ('application',null,3,'Solid','Reasonable and on-topic, but could have been written by half the pool.'),
    ('application',null,2,'Generic','Restates the prompt. No evidence, no specificity.'),
    ('application',null,1,'No effort','One line, off-topic, or clearly unedited.'),
    -- Live rounds
    ('coffee_chat',null,5,'Exceptional','Among the best you have seen this cycle. No reservations.'),
    ('coffee_chat',null,4,'Strong','Clearly above bar. A minor gap at most.'),
    ('coffee_chat',null,3,'On the fence','Fine, but nothing that separates them from the pool.'),
    ('coffee_chat',null,2,'Below bar','A real concern you can name specifically.'),
    ('coffee_chat',null,1,'No','Would not move forward under any read.'),
    ('group_showcase',null,5,'Exceptional','Among the best you have seen this cycle. No reservations.'),
    ('group_showcase',null,4,'Strong','Clearly above bar. A minor gap at most.'),
    ('group_showcase',null,3,'On the fence','Fine, but nothing that separates them from the pool.'),
    ('group_showcase',null,2,'Below bar','A real concern you can name specifically.'),
    ('group_showcase',null,1,'No','Would not move forward under any read.'),
    ('final_round',null,5,'Exceptional','Among the best you have seen this cycle. No reservations.'),
    ('final_round',null,4,'Strong','Clearly above bar. A minor gap at most.'),
    ('final_round',null,3,'On the fence','Fine, but nothing that separates them from the pool.'),
    ('final_round',null,2,'Below bar','A real concern you can name specifically.'),
    ('final_round',null,1,'No','Would not move forward under any read.')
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
create or replace function pairwise_reviewer_progress(p_cycle uuid)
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
    and is_staff()
  group by u.id, u.full_name, u.email, u.role
  order by u.full_name;
$$;

revoke all on function pairwise_reviewer_progress(uuid) from public, anon;
grant execute on function pairwise_reviewer_progress(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Funnel
-- ---------------------------------------------------------------------------

-- Maps a review/event stage onto the cohort stage it belongs to. Final Round
-- reviews attach to the `group_showcase` cohort; every other stage is itself.
create or replace function cohort_stage(s stage) returns stage
language sql immutable as $$
  select case when s = 'final_round' then 'group_showcase'::stage else s end;
$$;

create or replace function funnel_counts(p_cycle uuid)
returns table (stage stage, reached integer, active integer, rejected integer)
language sql stable security definer set search_path = public as $$
  select
    s.stage,
    count(a.id) filter (where array_position(enum_range(null::stage), a.stage)
                            >= array_position(enum_range(null::stage), s.stage))::integer,
    count(a.id) filter (where a.stage = s.stage
                          and a.status not in ('rejected', 'withdrawn'))::integer,
    count(a.id) filter (where a.stage = s.stage and a.status = 'rejected')::integer
  from unnest(enum_range(null::stage)) as s(stage)
  left join applications a on a.cycle_id = p_cycle and a.status <> 'withdrawn'
  -- `final_round` is not a cohort position (it shares Group Showcase's cohort),
  -- so it never gets its own funnel row.
  where is_staff() and s.stage <> 'final_round'
  group by s.stage
  order by array_position(enum_range(null::stage), s.stage);
$$;

revoke all on function funnel_counts(uuid) from public, anon;
grant execute on function funnel_counts(uuid) to authenticated;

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
-- Migration 008: Google Form real-time webhook sync
-- ---------------------------------------------------------------------------

alter table cycles
  add column if not exists webhook_secret text not null default encode(gen_random_bytes(16), 'hex');

comment on column cycles.webhook_secret is
  'Secret token passed by Google Apps Script webhook to authorize form submissions.';

create or replace function get_google_form_sync_config(p_cycle uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  target_cycle record;
begin
  if not current_role_is('admin') then
    raise exception 'only administrators may view sync configuration' using errcode = '42501';
  end if;

  if p_cycle is not null then
    select id, name, webhook_secret, is_active, year into target_cycle
    from cycles where id = p_cycle;
  else
    select id, name, webhook_secret, is_active, year into target_cycle
    from cycles where is_active limit 1;
  end if;

  if target_cycle.id is null then
    return jsonb_build_object('ok', false, 'error', 'No cycle found');
  end if;

  return jsonb_build_object(
    'ok', true,
    'cycle_id', target_cycle.id,
    'cycle_name', target_cycle.name,
    'is_active', target_cycle.is_active,
    'webhook_secret', target_cycle.webhook_secret
  );
end;
$$;

revoke all on function get_google_form_sync_config(uuid) from public, anon;
grant execute on function get_google_form_sync_config(uuid) to authenticated;

create or replace function rotate_cycle_webhook_secret(p_cycle uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  new_secret text;
begin
  if not current_role_is('admin') then
    raise exception 'only admins may rotate webhook secrets' using errcode = '42501';
  end if;

  new_secret := encode(gen_random_bytes(16), 'hex');

  update cycles
  set webhook_secret = new_secret
  where id = p_cycle;

  if not found then
    raise exception 'cycle not found' using errcode = '22000';
  end if;

  return jsonb_build_object('ok', true, 'cycle_id', p_cycle, 'webhook_secret', new_secret);
end;
$$;

revoke all on function rotate_cycle_webhook_secret(uuid) from public, anon;
grant execute on function rotate_cycle_webhook_secret(uuid) to authenticated;

create or replace function sync_form_submission(
  payload jsonb,
  p_secret text default null,
  p_cycle uuid default null
)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  target_cycle record;
  k            text;
  v            text;
  norm_k       text;
  
  -- Extracted core fields
  v_first_name   text := '';
  v_middle_name  text := null;
  v_last_name    text := '';
  v_email        text := '';
  v_phone        text := null;
  v_grad_year    integer := null;
  v_standing     text := null;
  v_majors       text := '';
  v_minor        text := null;
  v_gpa          numeric := null;
  v_gpa_type     text := null;
  v_hear_about   text[] := '{}';
  
  -- Extracted documents & essays
  v_resume_url               text := null;
  v_name_blocked_resume_url  text := null;
  v_headshot_url             text := null;
  v_why_tbg                  text := null;
  v_why_consulting           text := null;
  v_fun                      text := null;
  v_additional_comments      text := null;
  
  -- Demographics (optional)
  v_gender       text := null;
  v_race         text := null;
  v_first_gen    text := null;
  v_school       text := null;
  
  -- Internal variables
  existing_app   uuid;
  app_id         uuid;
  action_type    text := 'created';
  q              record;
  ans            text;
  warnings       text[] := '{}';
  ref_year       integer;
  clean_gpa      text;
  clean_grad     text;
begin
  if p_cycle is not null then
    select id, name, season, year, webhook_secret into target_cycle
    from cycles where id = p_cycle;
  else
    select id, name, season, year, webhook_secret into target_cycle
    from cycles where is_active limit 1;
  end if;

  if target_cycle.id is null then
    return jsonb_build_object('ok', false, 'error', 'No recruitment cycle found to sync into.');
  end if;

  if not is_staff() then
    if p_secret is null or p_secret <> target_cycle.webhook_secret then
      return jsonb_build_object('ok', false, 'error', 'Unauthorized: invalid or missing webhook secret.');
    end if;
  end if;

  if payload is null or jsonb_typeof(payload) <> 'object' then
    return jsonb_build_object('ok', false, 'error', 'Invalid payload: must be a JSON object.');
  end if;

  ref_year := target_cycle.year;

  for k in select jsonb_object_keys(payload) loop
    v := trim(coalesce(payload ->> k, ''));
    if v = '' then
      continue;
    end if;
    norm_k := lower(trim(k));
    
    if norm_k = 'email' or (norm_k like '%email%' or norm_k like '%e-mail%') then
      if v_email = '' then v_email := lower(v); end if;
    elsif norm_k = 'first_name' or (norm_k like '%first%name%' or norm_k like '%firstname%' or norm_k = 'first') then
      if v_first_name = '' then v_first_name := v; end if;
    elsif norm_k = 'last_name' or (norm_k like '%last%name%' or norm_k like '%lastname%' or norm_k like '%surname%' or norm_k = 'last') then
      if v_last_name = '' then v_last_name := v; end if;
    elsif norm_k = 'middle_name' or norm_k like '%middle%name%' or norm_k = 'middle' then
      if v_middle_name is null then v_middle_name := v; end if;
    elsif (norm_k = 'full_name' or norm_k = 'name' or norm_k like '%full%name%') and v_first_name = '' and v_last_name = '' then
      v_first_name := split_part(v, ' ', 1);
      v_last_name := nullif(trim(substr(v, length(v_first_name) + 1)), '');
      if v_last_name is null then v_last_name := v_first_name; end if;
    elsif norm_k = 'phone' or norm_k like '%phone%' or norm_k like '%mobile%' or norm_k like '%cell%' then
      if v_phone is null then v_phone := v; end if;
    elsif norm_k = 'grad_year' or norm_k like '%grad%year%' or norm_k like '%graduation%' or norm_k like '%class of%' then
      if v_grad_year is null then
        clean_grad := substring(v from '[0-9]{4}');
        if clean_grad is not null then
          v_grad_year := clean_grad::integer;
        end if;
      end if;
    elsif norm_k = 'standing' or norm_k like '%standing%' or norm_k like '%year in school%' then
      if v_standing is null then
        if norm_k like '%freshman%' or lower(v) like '%freshman%' or lower(v) like '%1st%' then v_standing := 'freshman';
        elsif norm_k like '%sophomore%' or lower(v) like '%sophomore%' or lower(v) like '%2nd%' then v_standing := 'sophomore';
        elsif norm_k like '%junior%' or lower(v) like '%junior%' or lower(v) like '%3rd%' then v_standing := 'junior';
        elsif norm_k like '%senior%' or lower(v) like '%senior%' or lower(v) like '%4th%' then v_standing := 'senior';
        end if;
      end if;
    elsif norm_k = 'majors' or norm_k = 'major' or norm_k like '%major%' or norm_k like '%field of study%' or norm_k like '%course of study%' then
      if v_majors = '' then v_majors := v; end if;
    elsif norm_k = 'minor' or norm_k like '%minor%' then
      if v_minor is null then v_minor := v; end if;
    elsif norm_k = 'gpa' or norm_k like '%gpa%' or norm_k like '%grade point%' then
      if v_gpa is null then
        clean_gpa := substring(v from '[0-9]+\.?[0-9]*');
        if clean_gpa is not null then
          begin
            v_gpa := clean_gpa::numeric;
          exception when others then
            v_gpa := null;
          end;
        end if;
      end if;
    elsif norm_k = 'gpa_type' or norm_k like '%gpa%type%' then
      if lower(v) like '%high%school%' or lower(v) like '%hs%' then
        v_gpa_type := 'high_school';
      else
        v_gpa_type := 'college';
      end if;
    elsif (norm_k like '%resume%' or norm_k like '%cv%') and not (norm_k like '%blind%' or norm_k like '%block%' or norm_k like '%redact%') then
      if v_resume_url is null and (v like 'http://%' or v like 'https://%') then
        v_resume_url := v;
      end if;
    elsif (norm_k like '%resume%' or norm_k like '%cv%') and (norm_k like '%blind%' or norm_k like '%block%' or norm_k like '%redact%') then
      if v_name_blocked_resume_url is null and (v like 'http://%' or v like 'https://%') then
        v_name_blocked_resume_url := v;
      end if;
    elsif norm_k like '%headshot%' or norm_k like '%photo%' or norm_k like '%picture%' then
      if v_headshot_url is null and (v like 'http://%' or v like 'https://%') then
        v_headshot_url := v;
      end if;
    elsif norm_k = 'why_tbg' or norm_k like '%why%tbg%' or norm_k like '%why%bruin%group%' then
      if v_why_tbg is null then v_why_tbg := v; end if;
    elsif norm_k = 'why_consulting' or norm_k like '%why%consulting%' then
      if v_why_consulting is null then v_why_consulting := v; end if;
    elsif norm_k = 'fun' or norm_k like '%fun%' or norm_k like '%not on%resume%' or norm_k like '%about you%' then
      if v_fun is null then v_fun := v; end if;
    elsif norm_k = 'additional_comments' or norm_k like '%additional%' or norm_k like '%anything else%' or norm_k like '%comments%' then
      if v_additional_comments is null then v_additional_comments := v; end if;
    elsif norm_k like '%gender%' or norm_k like '%pronoun%' then
      v_gender := lower(v);
    elsif norm_k like '%race%' or norm_k like '%ethnicity%' then
      v_race := lower(v);
    elsif norm_k like '%first%gen%' or norm_k like '%first-generation%' then
      v_first_gen := lower(v);
    elsif norm_k like '%school%' or norm_k like '%college of%' then
      v_school := lower(v);
    end if;
  end loop;

  if v_email = '' then
    return jsonb_build_object('ok', false, 'error', 'Email address could not be found in form submission.');
  end if;

  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    return jsonb_build_object('ok', false, 'error', format('Invalid email format: "%s"', v_email));
  end if;

  if v_first_name = '' then
    v_first_name := split_part(v_email, '@', 1);
    warnings := warnings || 'First name not found; defaulted from email.';
  end if;

  if v_last_name = '' then
    v_last_name := 'Applicant';
    warnings := warnings || 'Last name not found; defaulted to "Applicant".';
  end if;

  if v_grad_year is null then
    v_grad_year := ref_year + 4;
    warnings := warnings || format('Graduation year not found; defaulted to %s.', v_grad_year);
  end if;

  if v_majors = '' then
    v_majors := 'Undeclared';
    warnings := warnings || 'Major not found; defaulted to "Undeclared".';
  end if;

  if v_gpa is null then
    v_gpa := 3.50;
    warnings := warnings || 'GPA not found; defaulted to 3.50.';
  end if;

  if v_gpa < 0 or v_gpa > 4.3 then
    v_gpa := 4.00;
    warnings := warnings || 'GPA was outside standard 0.00-4.30 range; clamped to 4.00.';
  end if;

  if v_standing is null then
    v_standing := case
      when v_grad_year - ref_year >= 4 then 'freshman'
      when v_grad_year - ref_year = 3 then 'sophomore'
      when v_grad_year - ref_year = 2 then 'junior'
      else 'senior'
    end;
  end if;

  if v_gpa_type is null then
    v_gpa_type := case when v_standing = 'freshman' and target_cycle.season = 'fall' then 'high_school' else 'college' end;
  end if;

  select a.id into existing_app
  from applications a
  where a.cycle_id = target_cycle.id and lower(a.email) = v_email;

  if existing_app is not null then
    action_type := 'updated';
  end if;

  insert into applications (
    id, cycle_id, applicant_id, first_name, middle_name, last_name, email, phone,
    grad_year, standing, pool, majors, minor, gpa, gpa_type, hear_about,
    stage, status, submitted_at
  ) values (
    coalesce(existing_app, gen_random_uuid()),
    target_cycle.id,
    (select u.id from users u where u.email = v_email),
    v_first_name,
    v_middle_name,
    v_last_name,
    v_email,
    v_phone,
    v_grad_year,
    v_standing::standing,
    case when v_grad_year - ref_year >= 4 then 'freshman'::applicant_pool else 'sophomore_plus'::applicant_pool end,
    v_majors,
    v_minor,
    v_gpa,
    v_gpa_type::gpa_type,
    v_hear_about::hear_about[],
    'application'::stage,
    'in_progress'::application_status,
    now()
  )
  on conflict (id) do update set
    first_name  = excluded.first_name,
    middle_name = coalesce(excluded.middle_name, applications.middle_name),
    last_name   = excluded.last_name,
    phone       = coalesce(excluded.phone, applications.phone),
    grad_year   = excluded.grad_year,
    standing    = excluded.standing,
    pool        = excluded.pool,
    majors      = excluded.majors,
    minor       = coalesce(excluded.minor, applications.minor),
    gpa         = excluded.gpa,
    gpa_type    = excluded.gpa_type,
    updated_at  = now()
  returning id into app_id;

  for q in select id, key, prompt from questions where cycle_id = target_cycle.id loop
    ans := null;

    if q.key = 'why_tbg' and v_why_tbg is not null then ans := v_why_tbg;
    elsif q.key = 'why_consulting' and v_why_consulting is not null then ans := v_why_consulting;
    elsif q.key = 'fun' and v_fun is not null then ans := v_fun;
    elsif q.key = 'additional_comments' and v_additional_comments is not null then ans := v_additional_comments;
    elsif payload ->> q.key is not null and trim(payload ->> q.key) <> '' then ans := trim(payload ->> q.key);
    end if;

    if ans is null then
      for k in select jsonb_object_keys(payload) loop
        if lower(k) like '%' || lower(q.key) || '%' then
          ans := trim(coalesce(payload ->> k, ''));
          exit;
        end if;
      end loop;
    end if;

    if ans is not null and ans <> '' then
      insert into application_responses (application_id, question_id, answer, word_count, updated_at)
      values (app_id, q.id, ans, array_length(regexp_split_to_array(ans, '\s+'), 1), now())
      on conflict (application_id, question_id) do update set
        answer = excluded.answer,
        word_count = excluded.word_count,
        updated_at = now();
    end if;
  end loop;

  if v_resume_url is not null and v_resume_url <> '' then
    insert into documents (
      application_id, kind, storage_path, filename, content_type, byte_size, uploaded_at
    ) values (
      app_id,
      'resume'::document_kind,
      v_resume_url,
      'Resume (Google Drive)',
      'application/pdf',
      1,
      now()
    )
    on conflict (application_id, kind) do update set
      storage_path = excluded.storage_path,
      uploaded_at = now();
  end if;

  if v_name_blocked_resume_url is not null and v_name_blocked_resume_url <> '' then
    insert into documents (
      application_id, kind, storage_path, filename, content_type, byte_size, uploaded_at
    ) values (
      app_id,
      'name_blocked_resume'::document_kind,
      v_name_blocked_resume_url,
      'Redacted Resume (Google Drive)',
      'application/pdf',
      1,
      now()
    )
    on conflict (application_id, kind) do update set
      storage_path = excluded.storage_path,
      uploaded_at = now();
  end if;

  if v_headshot_url is not null and v_headshot_url <> '' then
    insert into documents (
      application_id, kind, storage_path, filename, content_type, byte_size, uploaded_at
    ) values (
      app_id,
      'headshot'::document_kind,
      v_headshot_url,
      'Headshot (Google Drive)',
      'image/jpeg',
      1,
      now()
    )
    on conflict (application_id, kind) do update set
      storage_path = excluded.storage_path,
      uploaded_at = now();
  end if;

  insert into application_events (
    application_id, actor_id, from_stage, to_stage, from_status, to_status, note
  ) values (
    app_id,
    null,
    null,
    'application'::stage,
    null,
    'in_progress'::application_status,
    format('Synced via Google Forms (%s)', action_type)
  );

  return jsonb_build_object(
    'ok', true,
    'action', action_type,
    'application_id', app_id,
    'email', v_email,
    'name', v_first_name || ' ' || v_last_name,
    'cycle_id', target_cycle.id,
    'cycle_name', target_cycle.name,
    'warnings', warnings
  );
end;
$$;

revoke all on function sync_form_submission(jsonb, text, uuid) from public;
grant execute on function sync_form_submission(jsonb, text, uuid) to anon, authenticated;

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

create or replace function get_demographics_summary(p_cycle uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  return get_demographics_breakdown(p_cycle);
end;
$$;

revoke all on function get_demographics_summary(uuid) from public, anon;
grant execute on function get_demographics_summary(uuid) to authenticated;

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
  if not current_role_is('admin') then
    raise exception 'only administrators can access stage deliberation data'
      using errcode = '42501';
  end if;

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
      a.submitted_at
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
  app_reviews as (
    select
      r.application_id,
      jsonb_agg(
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
      ) as reviews
    from reviews r
    join users u on u.id = r.reviewer_id
    where r.application_id in (select id from app_list)
    group by r.application_id
  ),
  app_responses as (
    select
      ar.application_id,
      jsonb_agg(
        jsonb_build_object(
          'prompt_id', q.id,
          'prompt', q.prompt,
          'answer', ar.answer
        ) order by q.position
      ) as responses
    from application_responses ar
    join questions q on q.id = ar.question_id
    where ar.application_id in (select id from app_list)
    group by ar.application_id
  ),
  app_docs as (
    select
      d.application_id,
      max(case when d.kind = 'resume' then d.storage_path end) as resume_url,
      max(case when d.kind = 'name_blocked_resume' then d.storage_path end) as name_blocked_resume_url
    from documents d
    where d.application_id in (select id from app_list)
    group by d.application_id
  ),
  app_slots as (
    select
      isl.application_id,
      jsonb_agg(
        jsonb_build_object(
          'id', isl.id,
          'application_id', isl.application_id,
          'stage', isl.stage,
          'scheduled_at', isl.scheduled_at,
          'location', isl.location,
          'interviewer_names', coalesce(
            (
              select jsonb_agg(u.full_name)
              from interview_slot_interviewers isi
              join users u on u.id = isi.user_id
              where isi.slot_id = isl.id
            ),
            '[]'::jsonb
          )
        ) order by isl.scheduled_at
      ) as slots
    from interview_slots isl
    where isl.application_id in (select id from app_list)
    group by isl.application_id
  ),
  app_assignments as (
    select
      ra.application_id,
      jsonb_agg(ra.reviewer_id) as assigned_reviewer_ids
    from review_assignments ra
    where ra.application_id in (select id from app_list)
    group by ra.application_id
  ),
  app_rankings as (
    select
      rk.application_id,
      rk.pool,
      rk.rank,
      rk.score,
      rk.wins,
      rk.losses,
      rk.comparison_count,
      rk.uncertainty
    from application_rankings(p_cycle) rk
  )
  select jsonb_build_object(
    'stage', v_cohort_stage,
    'cycleId', p_cycle,
    'targetClassSize', v_target_class,
    'candidates', coalesce(
      jsonb_agg(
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
            'submitted_at', a.submitted_at,
            'stage', a.stage,
            'status', a.status,
            'resume_url', coalesce(d.resume_url, ''),
            'name_blocked_resume_url', d.name_blocked_resume_url,
            'responses', coalesce(resp.responses, '[]'::jsonb),
            'assigned_reviewer_ids', coalesce(asg.assigned_reviewer_ids, '[]'::jsonb)
          ),
          'ranking', case
            when rk.application_id is not null then jsonb_build_object(
              'application_id', rk.application_id,
              'pool', rk.pool,
              'rank', rk.rank,
              'score', rk.score,
              'wins', rk.wins,
              'losses', rk.losses,
              'comparison_count', rk.comparison_count,
              'uncertainty', rk.uncertainty
            )
            else null
          end,
          'meanScore', sc.mean_score,
          'lowScore', sc.low_score,
          'highScore', sc.high_score,
          'reviewsCount', coalesce(sc.complete_reviews, 0),
          'reviews', coalesce(rev.reviews, '[]'::jsonb),
          'slots', coalesce(sl.slots, '[]'::jsonb),
          'responses', coalesce(resp.responses, '[]'::jsonb),
          'resumeUrl', d.resume_url,
          'nameBlockedResumeUrl', d.name_blocked_resume_url
        )
        order by
          case when v_cohort_stage = 'application' then coalesce(rk.score, -1) end desc nulls last,
          case when v_cohort_stage <> 'application' then coalesce(sc.mean_score, -1) end desc nulls last,
          a.full_name asc
      ),
      '[]'::jsonb
    )
  ) into v_result
  from app_list a
  left join app_scores_agg sc on sc.application_id = a.id
  left join app_reviews rev on rev.application_id = a.id
  left join app_responses resp on resp.application_id = a.id
  left join app_docs d on d.application_id = a.id
  left join app_slots sl on sl.application_id = a.id
  left join app_assignments asg on asg.application_id = a.id
  left join app_rankings rk on rk.application_id = a.id;

  return v_result;
end;
$$;

revoke all on function get_stage_deliberation_data(uuid, stage) from public, anon;
grant execute on function get_stage_deliberation_data(uuid, stage) to authenticated;

create or replace function batch_advance_candidates(
  p_app_ids       uuid[],
  p_target_stage  stage
)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_cohort_target stage;
  v_actor_id      uuid;
  v_count         integer := 0;
  v_rec           record;
begin
  if not current_role_is('admin') then
    raise exception 'only administrators can batch advance candidates'
      using errcode = '42501';
  end if;

  if p_app_ids is null or array_length(p_app_ids, 1) is null or array_length(p_app_ids, 1) = 0 then
    return 0;
  end if;

  v_cohort_target := case when p_target_stage = 'final_round' then 'group_showcase'::stage else p_target_stage end;
  v_actor_id := auth.uid();

  for v_rec in (
    select id, stage, status
    from applications
    where id = any(p_app_ids)
  ) loop
    update applications
    set stage = v_cohort_target,
        status = 'in_progress',
        updated_at = now()
    where id = v_rec.id;

    insert into application_events (
      application_id,
      actor_id,
      from_stage,
      to_stage,
      from_status,
      to_status,
      note
    ) values (
      v_rec.id,
      v_actor_id,
      v_rec.stage,
      v_cohort_target,
      v_rec.status,
      'in_progress',
      'Deliberation RPC: batch advanced to ' || v_cohort_target::text
    );

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

revoke all on function batch_advance_candidates(uuid[], stage) from public, anon;
grant execute on function batch_advance_candidates(uuid[], stage) to authenticated;

create or replace function batch_set_candidate_status(
  p_app_ids   uuid[],
  p_status    application_status,
  p_note      text default null
)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_actor_id  uuid;
  v_is_decided boolean;
  v_to_stage  stage;
  v_count     integer := 0;
  v_rec       record;
begin
  if not current_role_is('admin') then
    raise exception 'only administrators can modify candidate status in batch'
      using errcode = '42501';
  end if;

  if p_app_ids is null or array_length(p_app_ids, 1) is null or array_length(p_app_ids, 1) = 0 then
    return 0;
  end if;

  v_is_decided := p_status = 'accepted' or p_status = 'rejected';
  v_actor_id := auth.uid();

  for v_rec in (
    select id, stage, status
    from applications
    where id = any(p_app_ids)
  ) loop
    v_to_stage := case when v_is_decided and v_rec.stage = 'group_showcase' then 'decision'::stage else v_rec.stage end;

    update applications
    set status = p_status,
        stage = v_to_stage,
        updated_at = now()
    where id = v_rec.id;

    insert into application_events (
      application_id,
      actor_id,
      from_stage,
      to_stage,
      from_status,
      to_status,
      note
    ) values (
      v_rec.id,
      v_actor_id,
      v_rec.stage,
      v_to_stage,
      v_rec.status,
      p_status,
      coalesce(p_note, 'Deliberation RPC: status set to ' || p_status::text)
    );

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

revoke all on function batch_set_candidate_status(uuid[], application_status, text) from public, anon;
grant execute on function batch_set_candidate_status(uuid[], application_status, text) to authenticated;

create or replace function reset_candidate_stage_status(
  p_app_id  uuid,
  p_stage   stage
)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_cohort_stage stage;
  v_actor_id     uuid;
  v_rec          record;
begin
  if not current_role_is('admin') then
    raise exception 'only administrators can reset candidate status'
      using errcode = '42501';
  end if;

  v_cohort_stage := case when p_stage = 'final_round' then 'group_showcase'::stage else p_stage end;
  v_actor_id := auth.uid();

  select id, stage, status into v_rec
  from applications
  where id = p_app_id;

  if v_rec.id is null then
    return false;
  end if;

  update applications
  set stage = v_cohort_stage,
      status = 'in_progress',
      updated_at = now()
  where id = p_app_id;

  insert into application_events (
    application_id,
    actor_id,
    from_stage,
    to_stage,
    from_status,
    to_status,
    note
  ) values (
    p_app_id,
    v_actor_id,
    v_rec.stage,
    v_cohort_stage,
    v_rec.status,
    'in_progress',
    'Deliberation RPC: reset to ' || v_cohort_stage::text || ' in_progress'
  );

  return true;
end;
$$;

revoke all on function reset_candidate_stage_status(uuid, stage) from public, anon;
grant execute on function reset_candidate_stage_status(uuid, stage) to authenticated;

-- Foreign Key B-Tree Indexes (Performance & Integrity)
create index if not exists idx_pnm_group_hosts_member on pnm_group_hosts(member_id);
create index if not exists idx_round_attendance_checked_in_by on round_attendance(checked_in_by);
create index if not exists idx_coffee_chat_preferences_member on coffee_chat_preferences(member_id);
create index if not exists idx_interview_slot_interviewers_user on interview_slot_interviewers(user_id);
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
create or replace function delete_my_account()
returns jsonb
language plpgsql
security definer
set search_path = public, auth, storage
as $$
declare
  v_user_id uuid := auth.uid();
  v_role role;
begin
  if v_user_id is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  -- 1. Security check: only applicants may self-delete
  select role into v_role from public.users where id = v_user_id;
  if v_role is distinct from 'applicant' then
    raise exception 'staff accounts cannot be self-deleted via applicant portal' using errcode = '42501';
  end if;

  -- 2. Delete Supabase Storage objects (resumes, blind resumes, headshots)
  delete from storage.objects
  where bucket_id = 'documents'
    and (
      split_part(name, '/', 1)::uuid = v_user_id
      or exists (
        select 1 from public.applications a
        where a.applicant_id = v_user_id
          and a.id = split_part(name, '/', 1)::uuid
      )
    );

  -- 3. Delete from public.users (Cascades to applications, responses, demographics, documents, etc.)
  delete from public.users where id = v_user_id;

  -- 4. Delete Supabase Auth record
  delete from auth.users where id = v_user_id;

  return jsonb_build_object('ok', true, 'deleted_user_id', v_user_id);
end;
$$;

grant execute on function delete_my_account() to authenticated;

-- ---------------------------------------------------------------------------
-- Backend service role (Slice 1.5 — see db/migrations/034_backend_auth_context.sql)
-- ---------------------------------------------------------------------------
-- The FastAPI backend connects as this dedicated login role. It is NOT the table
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
