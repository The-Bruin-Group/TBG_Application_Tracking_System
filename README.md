# The Bruin Group — Applicant Tracking System

Recruiting ATS for The Bruin Group. React frontend, Postgres on Supabase.

## Status

The database is real and deployed: schema, row-level security, authentication, the
spreadsheet importer, cycle management, and all scoring live in Postgres.

The frontend is partway across. Auth, cycles, the importer, the scoreboard, the rankings,
the team screen, and the applicant table read live data. The remaining screens — admin
home, grading, demographics, the applicant's own form and progress — still read the
in-memory mock in `frontend/src/mock/`. Porting those reads is the main outstanding work.

## Running it

```bash
cd frontend
npm install
npm run dev
```

Then open http://localhost:5173.

`frontend/.env.local` needs the project credentials, prefixed for Vite:

```
VITE_SUPABASE_URL=https://<project>.supabase.co
VITE_SUPABASE_ANON_KEY=<anon key>
```

The anon key is public by design — every table is behind row-level security, so what it
can read depends entirely on who is signed in.

Database setup, migrations, and seed data are documented in [`db/README.md`](db/README.md).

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

| Route | Who | What it does | Data |
| --- | --- | --- | --- |
| `/home` | Admin | Counts, round timeline, grading coverage, what needs attention | mock |
| `/member` | Member | Round timeline plus their grading queue | mock |
| `/compare` | Admin + member | Name-blind pairwise review of two applications | mock |
| `/rankings` | Admin | Calibrated ranking per pool, and the assignment generator | **live** ranking |
| `/grade` | Admin + member | One candidate at a time; rubric follows the round | mock |
| `/scoreboard` | Admin | Per-grader progress and score calibration | **live** |
| `/demographics` | Admin | Composition at every round | mock |
| `/applicants` | Admin | Full applicant table, detail drawer, advance/accept/reject | **live** |
| `/import` | Admin | Load the applicant roster from a spreadsheet | **live** |
| `/cycles` | Admin | Start a cycle, choose one, move it through the rounds | **live** |
| `/team` | Admin | Roster, roles, and who is allowed to join | **live** |
| `/apply` | Applicant | Submission form | mock |
| `/progress` | Applicant | Progress timeline and next interview | mock |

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
db/
  schema.sql       Full current schema — a fresh database needs only this
  seed.sql         25 development applicants, generated from the mock data
  migrations/      Ordered deltas for databases already deployed
frontend/src/
  api/             Live reads: scoring, team
  types/           Domain types, snake_case to match the database
  mock/            Seed data + fake API — what the unported screens still read
  context/         Session (auth) and Cycle (which cycle you are in)
  components/      Layout, drawer, shared UI primitives
  pages/           One file per screen
```

## Outstanding

The full checklist lives in [`docs/ROADMAP.md`](docs/ROADMAP.md). The short version:

- Port the remaining screens off `frontend/src/mock/api.ts` — until then, imported
  applicants do not appear anywhere in the app
- File storage: resumes and headshots are recorded in `documents` but nothing uploads yet
- The application form does not collect demographics, so they arrive empty
- Interview scheduling and coffee chat grouping: tables and rules exist, the UI does not
- Email: no invitations, reminders, or decision letters
- No tests and no CI
