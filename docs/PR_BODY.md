## Summary

Moves the app off its in-memory mock and onto a real Postgres backend on Supabase: schema
with row-level security, authentication with a staff allowlist, spreadsheet import, cycle
management, and all scoring computed server-side.

## Related issue

Closes #

## Changes

**Database** (`db/`, new)
- 18 tables, enums matching the TypeScript unions so Pydantic models can sit between them
  unchanged. RLS on every table without exception.
- Demographics live in their own table behind an admin-only policy.
- Members have no read policy on `applications` at all — they read
  `reviewer_applications`, a view that nulls out name, email, and phone while a cycle sits
  at its name-blind resume round, and reveals them from the coffee chat onward. It follows
  each cycle's own stage, so it flips automatically when a round is advanced.
- `seed.sql` is generated from the existing frontend mock by `scripts/gen-seed.mjs`, so
  development data matches what the screens already render.

**Auth** (`SessionContext`, `Login.tsx`)
- Real sign in / sign up / sign out. The dev-only "View as" role switcher is gone.
- Club roles come only from `staff_allowlist`, assigned by a database trigger at signup.
  A signup asking for `role: "admin"` in its metadata is ignored. Anyone who finds the URL
  and registers gets an applicant account, which reaches exactly one record: their own
  application.

**Cycles** (`/cycles`)
- Create, select, and advance cycles. Selecting one changes only your view; making one
  live moves the whole club and is behind a confirmation.
- Creating a cycle also creates its prompts and scoring rubric, copied from the most
  recent cycle — a cycle without them silently drops essays on import and treats every
  review as permanently incomplete.

**Import** (`/import`)
- Reads .xlsx or .csv, shows the columns found, guesses the mapping, and lets an admin
  correct it, so the file need not match any particular format.
- Validation runs in the database over every row before anything is written. If any row
  fails, nothing is written. Re-importing a corrected sheet updates by email rather than
  duplicating.

**Scoring** (`api/scoring.ts`, `/scoreboard`, `/rankings`)
- Review means, completeness, reviewer calibration, funnel counts, and the Bradley-Terry
  ranking all moved into Postgres. `ROUND_CONFIG` came with them as `round_categories` and
  `rubric_bands`.

**Team** (`/team`)
- Live roster with real workload, plus the allowlist UI that was missing — inviting a
  member previously required hand-written SQL.

**Fixes**
- `ApplicationForm`: a `useMemo` captured the whole form but only re-ran when `hear_about`
  changed, so ticking a checkbox after typing your name silently discarded the name.
- `useAsync` had no error path and left the spinner running forever on a failed request.
- Three high-severity advisories resolved via `npm audit fix`.

## Testing

- [x] Ran the app locally and checked the affected screen(s)
- [x] `npm run lint` passes (only fast-refresh hints remain)
- [x] `npm run build` passes

Verified against the live database with real signed-in sessions rather than by reading the
SQL:

| check | result |
| --- | --- |
| Member reads demographics / applicants table / allowlist / audit trail | blocked |
| Member creates a cycle, imports, advances the round, self-promotes | blocked |
| Member during resume round | 25 applications, **0 names** |
| Member at group showcase | 25 applications, 25 names |
| Signup with `role: "admin"` in metadata | lands as `applicant` |
| Bradley-Terry SQL vs. the TypeScript it replaces | max difference **3.3e-16** |
| Seed applied three times consecutively | no drift |

## Notes for reviewers

**There are now two schemas in the repo.** `backend/sql/schema.sql` arrived on `main`
while this branch was in progress, and `db/schema.sql` here covers the same ground in more
depth (RLS, auth, scoring, cycles) and is already applied to the live Supabase project.
These need reconciling and it should be a team decision, not a merge resolution — see the
first item under "Correctness and hygiene" in `docs/ROADMAP.md`.

**This branch needs merging with `main`.** It was cut before those two commits landed, and
they touch ten of the same files: `App.tsx`, `AppLayout.tsx`, `mock/data.ts`,
`ApplicantProgress`, `ApplicationForm`, `ApplicationRankings`, `GradingScreen`,
`Scoreboard`, `types/index.ts`, and `README.md`. I did not auto-resolve those, because
doing so risked silently dropping the other work.

**Most screens still read the mock.** Admin home, applicants, grading, compare,
demographics, and the applicant's own form and progress are unchanged, so imported
applicants do not appear in the app yet. That port is the top item in `docs/ROADMAP.md`
and the highest-value next step.

**Two things needing a decision**, both listed in the roadmap:
- The staff email domain rule is built and tested but switched off, so any address can
  hold a staff role if an admin grants it.
- Supabase free tier pauses after about a week of inactivity, which matters for a club
  that recruits twice a year.
