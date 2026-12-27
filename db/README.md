# Backend & Database

`schema.sql` is the full Postgres/Supabase schema — 22 tables, enums, constraints,
triggers, and row-level security policies. It has been run against a live Postgres and
its constraints tested; see [Verification](#verification).

Apply it with:

```bash
npm run db:schema
# or directly:
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/schema.sql
```

It references `auth.users` and `auth.uid()`, so it expects a Supabase database.

## Where the shapes came from

Two sources, reconciled:

- **`client/src/types/index.ts`** — written in snake_case to mirror the
  database columns and TypeScript domain models, so most tables are a direct translation.
- **The recruiting notes** — questions, documents, per-round comments, and the coffee
  chat grouping rules, none of which the frontend could tell us.

Where the two disagreed, the notes below say which won and why.

## Decisions worth knowing about

**Comments are one table, not two.** The notes keep comments on the application
(`[round: member: comments]`) *and* on the member (`ArrayOfCommentsCoffeeChat`, keyed by
application). Those are the same fact read from two directions. It's a single `reviews`
table with two indexes — `reviews_by_application_idx` and `reviews_by_reviewer_idx` — so
both reads are fast and there is no second copy to fall out of sync.

**Responses are keyed by question, not by array position.** The notes describe
`Responses array → ((0) answer to question 1, ...)`. Positional storage breaks the moment a
prompt is inserted, removed, or reordered between cycles — every historical answer shifts
by one. `application_responses` is keyed by `question_id`; the question number from the
notes lives on as `questions.position`, for display order only. This matches what the
frontend already does deliberately: scores key off `prompt_id`, never the prompt text.

**All four questions are rows, and `is_scored` sorts them out.** Why TBG and Why
Consulting are scored; the fun question and additional comments are not. That flag is what
lets them share a table without implying reviewers have to grade them. Two consequences
for the frontend:

- `additional_comments` is currently a column on `Application` and would become a
  response row like the others.
- There is no fun question in `ApplicationForm.tsx` yet, and no `fun` category in
  `ROUND_CONFIG` — adding the question means deciding whether it's scored (currently
  modelled as not).

**Scores and notes are `jsonb`, not columns.** Each round grades different things.
Keeping `scores` and `note_fields` as documents keyed by the ids in `ROUND_CONFIG` is what
makes one `reviews` table serve all five rounds. A trigger still enforces that every score
is an integer 1–5 or null, so the scoreboard's calibration numbers can't be poisoned by a
bad client.

**Everything is scoped to a cycle.** The notes have no cycle concept. Without one, next
year's applicants collide with this year's. A partial unique index enforces that exactly
one cycle is active at a time.

**`pool` is stored, not derived.** The frontend computes freshman vs sophomore+ from
graduation year in a helper. The coffee chat grouping rules depend on it and the
derivation differs between a fall and a winter cycle, so it's a column.

**There is no demographics table.** The optional self-reported demographics and their
admin breakdown screen were removed in `20260918000000_drop_demographics.sql`; the app
collects none.

**Documents are visible per kind.** During the resume round a member can open the
`name_blocked_resume` and the headshot, not the named resume; that is what makes name-blind
pairwise review actually name-blind. The Worker decides (`documentVisibleTo` in
`server/src/authz/policies.ts`) and only then signs a URL for the file.

**Names are hidden from members during the resume round, and only then.** That round is
decided by name-blind pairwise comparison; from the coffee chat onward reviewers meet the
candidates in person, so names are theirs to see.

Since the authorization move this is the Worker's rule — `namesVisible` in
`server/src/authz/policies.ts`, per the application's own cycle — tested in
`server/src/__tests__/authz.test.ts`. Browser roles can't read the database at all (stage
4a), so there is no direct read to mask. It used to take RLS plus a name-masking
`reviewer_applications` view (RLS filters rows, not columns); the view was dropped in stage
4b.

Verified against the live database with a real member session: at the resume round they
get 25 applications with 0 names and 0 applicant accounts; at group showcase, 25 of each.
Admins are unaffected throughout.

**Rankings are not a table.** The Bradley–Terry fit is cheap at this pool size, and a
stale ranking is worse than no ranking. Compute it on read; promote to a materialized view
only if comparison volume makes that hurt.

**There's an audit table.** `application_events` records who advanced, accepted, or
rejected someone, and when. One table, and it answers the question that always gets asked
after decisions go out.

**Only the Worker reaches the database.** The anon key is public by design, so the browser
roles (`anon`, `authenticated`) have no privileges in schema `public` and no `USAGE` on it;
default privileges keep new objects closed to them. The Worker uses the service key, which
bypasses RLS. **RLS stays on for all 22 tables, with no policies** — the backstop: were a
browser role ever granted a table by mistake, it would still read no row and change none.
`db/tests/test_table_grants.sql` and `test_function_grants.sql` fail if a migration opens
anything to a browser role.

**Signups are mirrored into `public.users` by a trigger.** Supabase writes to `auth.users`,
which nothing else can reference. `on_auth_user_created` copies the new row across, taking
names from the signup metadata. The role always starts at `applicant` and is raised by an
admin from the team screen, so signing up can never make you staff.

## The coffee chat rules, as encoded

- `pnm_groups.capacity` defaults to 5, enforced by a trigger rather than by hope. An
  admin moving someone into a full group raises it, up to 12.
- `pnm_groups.pool` is `freshman` or `sophomore_plus` normally, and `mixed` for the
  leftover group — the case where neither pool can fill a group on its own.
- `pnm_group_members` has a composite key on `(stage, application_id)`, so a PNM can't
  land in two coffee chat groups. A composite foreign key on `(group_id, stage)` stops a
  showcase row from pointing at a coffee chat group.
- Group showcase uses the same tables with no pool constraint, since that round is fully
  random.

### Resolved: member picks are not a feature

The note "they are mandated to choose from tbg members, then we just randomly assign them
to a randomly generated PNM group" once read two ways — picks as hosting preferences, or
picks collected but unused. This is settled: PNM member picks are not being built. The
`coffee_chat_preferences` table that held the ranked picks was never read or written by any
code path and was dropped in migration 055. Grouping is random within pool, and
`pnm_group_hosts` assigns members to groups independently of any pick.

## Verification

The schema was applied to a throwaway Postgres database with `auth.users` and `auth.uid()`
stubbed, then exercised with twelve tests. All twelve behaved as intended, and every one of
the tables came back with RLS enabled and at least two policies attached:

*(That was the original RLS design. Since stage 4 of the authorization move the tables have
RLS enabled with no policies; see "Only the Worker reaches the database" above.)*

| # | Test | Result |
| --- | --- | --- |
| 1 | Five PNMs fit in one group | inserted |
| 2 | Sixth PNM in a full group | rejected — `group … is full (capacity 5)` |
| 3 | Same PNM in two coffee chat groups | rejected — unique violation |
| 4 | Showcase member row pointing at a coffee chat group | rejected — FK violation |
| 5 | Draft review with an unscored (null) category | inserted |
| 6 | Review score of 7 | rejected — `scores must be integers 1-5` |
| 7 | Pairwise pair stored out of order | rejected — check violation |
| 8 | Pairwise winner not one of the two applications | rejected — check violation |
| 9 | A second active cycle | rejected — unique violation |
| 10 | Two applications for one person in one cycle | rejected — unique violation |
| 11 | `full_name` generated column | correct |
| 12 | Signup into `auth.users` mirrors to `public.users` | row created, role `applicant` |

The scratch database was dropped afterward.

## Who is allowed to be staff

Every signup becomes an `applicant` — the trigger never reads a role from signup metadata,
so a crafted signup asking for `role: "admin"` is ignored. A club role is granted
afterwards by an admin promoting an existing account from the Team screen (an ordinary
`users.role` update, guarded by `enforce_staff_email_domain` and the keep-an-active-admin
rule). There is no email allowlist and no invite email.

That is what stops a UCLA student who finds the URL from seeing anything. They can create
an account, but an applicant account reaches exactly one record: their own application.

To grant club access, the person signs up first, then an admin promotes them:

```sql
update public.users set role = 'admin' where email = 'you@bruingroup.org';
```

(The email-invite / `staff_allowlist` mechanism was retired in
`20261002000000_retire_staff_allowlist.sql`.)

**Email confirmation must stay on** (Supabase → Authentication → Providers → Email). An
imported application links itself to whoever signs up with its email address, so
confirmation is what proves they own that inbox.

## Designing the application

Applications are collected only through the in-app form. An admin edits it on the Application
Form screen, which calls `save_application_form(p_cycle, p_layout, p_field_config, p_questions)`
through the Worker. In one transaction it stores the step layout (`cycles.form_layout`), which
standard fields are asked for (`cycles.field_config`) and the ordered questions, matched by `key`.
A null `form_layout` means the standard three steps.

An answered question keeps its type and its existing options, and taking it off the form sets
`questions.archived_at` instead of deleting it, so the answers survive. Only a question nobody
has answered is deleted.

The earlier ingestion paths — the `import_applications` spreadsheet importer and the Google
Forms webhook sync (`sync_form_submission`) — were removed in migration 037. The Worker's
own spreadsheet importer and its Google Drive queue followed in December 2026: every
application now comes through `/apply`.

## Applying it

**A fresh database needs `schema.sql` alone.** Every migration in `migrations/` is folded
into it, so applying both would fail on duplicate objects. The migrations exist only for
databases that are already deployed and need a specific delta:

| | |
| --- | --- |
| `001_stage_aware_name_visibility.sql` | Name-blind resume round for members |
| `002_staff_allowlist_and_import.sql` | Allowlist, nullable applicant, spreadsheet import |
| `003_admin_write_policies.sql` | Admin delete/insert on applications, demographics edits |

### Knowing where the database stands

`db/migrate.sh plan` reports **`position`** — the highest applied migration — and that is
the number to read, not `applied`. The count is a cardinal that looks like an ordinal:
this directory has duplicate numbers (`036`, `037` each appear twice) and a gap at `048`
left by a rebase renumber, so "54 applied" has never meant "through 054". The two were
equal once by coincidence, which is exactly how it misleads.

`plan` also reports:

- **gaps** — a pending migration sorting *below* `position`, meaning every migration after
  it already ran. `apply` refuses to run in that state; override with
  `ALLOW_OUT_OF_ORDER=1` only when the migration is genuinely independent of everything
  that followed.
- **orphans** — a recorded version with no file, from a rename, deletion, or squash. A
  warning, not an error.
- **recent** — who applied the last few migrations and when. Migrations reach the database
  from more than one place: this script run by hand, and the `db-migrate` workflow. No
  single caller's run history is the ledger; `public.schema_migrations` is.

### Naming new migrations

Use a UTC timestamp prefix — `YYYYMMDDHHMMSS_description.sql`, e.g.
`20260904214600_add_widget_table.sql`. Lexicographic order equals chronological order,
which is what apply order depends on, and two branches cannot collide the way sequential
integers do. Every duplicate number here, and the `048` gap, came from parallel branches
each taking "the next number". Digits sort before `2`, so the existing `0NN_` files keep
their place ahead of timestamped ones.

Write each file as one transaction, `begin;` first and `commit;` last, or with neither
(the runner then wraps it). It is recorded as applied in that same transaction, so a
failure leaves nothing half-done. `db/migrate.sh check` tests this, and CI runs it.

**Never renumber a migration that has been applied.** `version` is the filename stem and
the primary key of `schema_migrations`, so renaming an applied migration orphans its row
and makes the file look pending.

## Running it

From the Supabase dashboard, SQL Editor → paste `schema.sql` → Run. Or from a terminal,
with the connection string from Connect → Direct connection string:

```bash
psql "postgresql://postgres:[PASSWORD]@db.[PROJECT_REF].supabase.co:5432/postgres" \
  -v ON_ERROR_STOP=1 -f db/schema.sql
```

Afterwards, Database → Tables should show 17, and Enumerated Types should show 15.

Development and test data no longer live in `seed.sql` — it is intentionally cleared (see
[seed.sql](#seedsql) below). The project now uses the synthetic dataset under `synthetic/`.

## Testing a branch against a copy of prod

`db/scripts/prod_copy.sh` loads prod's data into the local Supabase stack and applies the
branch's pending migrations on top, so a branch can be tried against real data before its
migrations reach prod.

```bash
npx supabase start
PROD_DB_URL="postgresql://postgres.[PROJECT_REF]:[PASSWORD]@aws-1-us-east-2.pooler.supabase.com:5432/postgres" \
  db/scripts/prod_copy.sh dump
db/scripts/prod_copy.sh restore
db/scripts/prod_copy.sh env
npm run build:worker && npx wrangler dev --port 8787 --env-file .env.localdb
npm run dev --workspace=client -- --mode localdb
```

- **Only `dump` touches prod, and it only reads.** `pg_dump` runs in a read-only
  transaction. `restore` and `env` work only on the local stack at `127.0.0.1`.
- **Signing in:** accounts keep their prod passwords, since the password hashes are copied.
  Auth emails go to the local inbox at http://127.0.0.1:54324, and the local env has no
  Google or Resend keys, so nothing reaches applicants or Drive.
- **Storage:** only the bucket settings are copied, not the files, so document links
  return 404.
- **Real data:** the dump holds applicant data and password hashes. It is written outside
  the repo (`~/.tbg-prodcopy`). When you're done, run `db/scripts/prod_copy.sh clean` and
  `npx supabase stop --no-backup`.

## seed.sql

`db/seed.sql` is **intentionally cleared** — applying it (or `npm run db:seed`) inserts
nothing. The project now uses the synthetic dataset under `synthetic/` for development and
testing instead of the old mock fixtures:

| | |
| --- | --- |
| Applicants | 300 generated resumes (`synthetic/output/pdf`) + LaTeX sources |
| Written answers | `why_tbg` / `why_consulting` per applicant, each under the 250-word limit |
| Import sheet | `synthetic/output/responses.csv`, one row per applicant; nothing in the app loads it |

Regenerate with `python3 synthetic/generate_resumes.py --count 300` then
`python3 synthetic/generate_responses.py`. `synthetic/output/` is gitignored, so the
generated PDFs and CSVs are not committed.

The old mock data generator was in `scripts/gen-seed.mjs`.

### Removing seeded data from a live database

`db/cleanup.sql` removes previously-seeded data from a deployed database: the
`Fall 2026 Recruitment` cycle, the in-app `Winter 2027 Recruitment` test cycle, the two
`@bruingroup.org` test members, and the 26 mock `@ucla.edu` applicant accounts. It targets
entities by cycle name and exact email — never a `@ucla.edu` wildcard — so imported
synthetic applicants (which share the domain) are left untouched, and it runs in a
transaction. Use an admin / service-role connection:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/cleanup.sql
```

### Seeding Supabase auth, the hard-won details

Applied and verified against the live project. Three things the first attempt got wrong,
all of which produce confusing errors rather than obvious ones:

- **The token columns must be `''`, not NULL.** `confirmation_token`, `recovery_token`,
  `email_change`, and friends get scanned into Go strings by GoTrue, and a NULL makes
  *every* login fail with `Database error querying schema` — an error that points at the
  schema rather than the data.
- **Each user needs an `auth.identities` row.** Without one the password grant fails even
  though the account exists and the password is right.
- **`auth.identities.email` is a generated column**, so it must be left out of the insert
  and derived from `identity_data` instead.

## Not in here yet

- Seed/fixture data. Synthetic applicant generators produce realistic applicants.
- Migrations are managed incrementally via `db/migrate.sh` applying versioned scripts
  in `db/migrations/` against the Supabase database.
- ~~Storage bucket policies.~~ Not needed: both buckets are private and the Worker only
  signs a URL after `documentVisibleTo` / the avatar rules allow it. (The bucket policies
  that existed for direct browser access were dropped in stage 4c.)
