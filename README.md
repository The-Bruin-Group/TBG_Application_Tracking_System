# The Bruin Group — Applicant Tracking System

Recruiting ATS for The Bruin Group. React frontend, Postgres on Supabase.

## Status

The database is real and deployed: schema, row-level security, authentication, the
spreadsheet importer, Google Forms sync, cycle management, and all scoring live in
Postgres.

The frontend is all the way across. Every screen reads live data — the in-memory mock is
gone, and there is nothing left importing `frontend/src/mock/`. The remaining work is
features that were never mocked in the first place: file uploads, interview scheduling,
coffee-chat grouping, and email. See [Outstanding](#outstanding).

The frontend is deployed on Vercel (`frontend/vercel.json`).

## Running it

From the repository root:

```bash
npm install
npm run dev
```

Then open http://localhost:5173.

`frontend/.env.local` needs the project credentials, prefixed for Vite. Copy
`frontend/.env.example` and fill in from your Supabase project (Settings → API):

```
VITE_SUPABASE_URL=https://<project>.supabase.co
VITE_SUPABASE_ANON_KEY=<anon key>
```

The URL must be the project root — no path, no trailing slash; supabase-js adds its own
`/auth/v1` and `/rest/v1`. The anon key is public by design — every table is behind
row-level security, so what it can read depends entirely on who is signed in.

Database setup, migrations, and seed data are documented in [`backend/README.md`](backend/README.md).

## Who can see what

Three roles, enforced in the database rather than the UI:

| | applicant | member | admin |
| --- | --- | --- | --- |
| Own application | ✓ | | ✓ |
| Applicant roster | | via a masked view | ✓ |
| Applicant names during the resume round | | **no** | ✓ |
| Demographics | | **no** | ✓ |
| Grading queue | | own assignments | everyone |
| Cycles, import, team | | | ✓ |

Two rules are worth stating outright, because they are the reason the schema looks the way
it does:

**Demographics never reach a reviewer.** Not filtered in the client — served from an
admin-only table with its own policy, because anything omitted only in the browser is one
devtools tab away.

**The resume round is name-blind.** Members have no read policy on `applications` at all;
they read `reviewer_applications`, a view that nulls out name, email, and phone while the
cycle sits at its first round, and reveals them from the coffee chat onward. It follows
each cycle's own stage, so it flips automatically when a round is advanced.

**Anyone can create an account, and that is fine.** A signup with no invitation becomes an
applicant, which reaches exactly one record: their own application. Club roles come only
from the staff allowlist, managed on the Team screen.

## Recruitment funnel

`Application → Coffee Chat → Group Showcase → Final Round → Decision`

Defined once in `frontend/src/types/index.ts` (`STAGE_ORDER`, `STAGE_LABELS`); every screen
derives its stage UI from there.

An applicant's `stage` and the cycle's `current_stage` are different things: the first is
where one person is, the second is what the club as a whole is working on. `/cycles` moves
the second, `/applicants` moves the first.

## Screens

Every screen reads live data from Postgres.

| Route | Who | What it does |
| --- | --- | --- |
| `/home` | Admin | Counts, round timeline, grading coverage, what needs attention |
| `/member` | Member | Round timeline plus their grading queue |
| `/compare` | Admin + member | Name-blind pairwise review of two applications |
| `/rankings` | Admin | Calibrated ranking per pool, and the assignment generator |
| `/grade` | Admin + member | One candidate at a time; rubric follows the round |
| `/scoreboard` | Admin | Per-grader progress and score calibration |
| `/demographics` | Admin | Composition at every round |
| `/applicants` | Admin | Full applicant table, detail drawer, advance/accept/reject |
| `/import` | Admin | Load the applicant roster from a spreadsheet |
| `/cycles` | Admin | Start a cycle, choose one, move it through the rounds |
| `/team` | Admin | Roster, roles, and who is allowed to join |
| `/apply` | Applicant | Submission form |
| `/progress` | Applicant | Progress timeline and next interview |

## Cycles

A cycle is a recruiting season. Exactly one is *live* at a time, enforced by a partial
unique index; admins can *view* any of them without disturbing anyone else, via the picker
in the header.

Creating a cycle also creates its written prompts and its scoring rubric, copied from the
most recent cycle. That is not a convenience: a cycle with no questions silently drops
every essay on import, and one with no scoring categories treats every review as forever
incomplete.

## Importing applicants

`/import` reads .xlsx or .csv, shows the columns it found, guesses the mapping from the
header names, and lets an admin correct it — so the file does not have to match any
particular format.

Validation runs in the database over every row before anything is written. If any row
fails, nothing is written at all. Matching is on email within the cycle, so re-importing a
corrected sheet updates rather than duplicating.

Imported applicants have no accounts. If one later signs up with the same address, their
application links itself to the new account.

A live Google Form can also feed the cycle directly: an Apps Script on the linked sheet
(`scripts/google-forms-sync.gs`) posts each new submission to a database webhook, so
responses land without a manual export. Setup is documented in
[`docs/GOOGLE_FORMS_SYNC.md`](docs/GOOGLE_FORMS_SYNC.md).

## Scoring

Every score is computed in Postgres. Nothing in the browser decides a number that anyone
sees twice.

- Each reviewer scores the round's categories 1–5; the overall is their unweighted mean
  (`review_scores`).
- A review counts as complete only once every category for that round has a score. What a
  round scores lives in `round_categories`, and what each 1–5 means lives in
  `rubric_bands` — both per cycle, both editable without a release.
- The resume round is decided by **name-blind pairwise comparison** rather than absolute
  scores. Reviewers pick the stronger of two applications; a Bradley-Terry fit
  (`application_rankings`) turns many overlapping, incomplete comparisons into a ranking
  without every member reading every file. Each row carries an uncertainty so admins can
  see who needs more comparisons.
- Applications are ranked within pools — freshman and sophomore+ — so a first-year is not
  measured against a junior's resume.
- Reviewer calibration (`reviewer_progress`) surfaces harsh and lenient graders by
  comparing each reviewer's mean against the club's.

Scoring separately per category is deliberate: it shows whether someone is a strong writer
with a thin resume, and it makes calibration measurable.

## Layout

```
backend/
  schema.sql       Full current schema — a fresh database needs only this
  seed.sql         25 development applicants
  migrations/      Ordered deltas for databases already deployed
  tests/           SQL RLS assertions & adversarial penetration suites
  scripts/         Seed generator and Google Forms Apps Script
frontend/src/
  api/             Live reads/writes: applications, overview, reviews, pairwise,
                   scoring, demographics, team
  lib/             The Supabase client
  types/           Domain types, snake_case to match the database
  context/         Session (auth) and Cycle (which cycle you are in)
  components/      Layout, drawer, shared UI primitives
  pages/           One file per screen
  __tests__/       Node test suites for the API and portal logic
docs/              Roadmap, Design System, Test Infra, and Google Forms sync
```

## Tests

- **All Tests** — `npm test` or `npm run test:all` runs the frontend suites and the adversarial security test harnesses from the root.
- **Frontend** — `npm run test:frontend` runs the Node test runner in `frontend/src/__tests__/`; `npm run build` (tsc + vite) is the type-check and bundle gate.
- **Adversarial** — `npm run test:adversarial` executes the security penetration suites in `backend/tests/adversarial/`.
- **SQL** — `npm run db:test` (or `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f backend/tests/test_rls_security.sql`) re-runs the row-level security policies as each role, checking for privilege escalation, PII unmasking, and score leakage.

The test approach is written up in [`docs/TEST_INFRA.md`](docs/TEST_INFRA.md).

## Outstanding

The full checklist lives in [`docs/ROADMAP.md`](docs/ROADMAP.md). The short version — all
features that were never mocked to begin with:

- File storage: resumes and headshots are recorded in `documents` but nothing uploads yet
- The application form does not collect demographics, so real submissions arrive empty
- Interview scheduling and coffee chat grouping: tables and rules exist, the UI does not
- Reviewer assignment beyond the resume round has no UI
- Email: no invitations, reminders, or decision letters
- No CI — nothing runs lint, build, or the tests on a PR
