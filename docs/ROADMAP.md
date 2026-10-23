# What still needs building

A working checklist, ordered by what blocks the most. Items are grouped by whether they
stop the app being usable, make it usable for a real cycle, or make it good.

Status legend: `[ ]` not started · `[~]` partly there · `[x]` done

---

## 1. Blocking — the app cannot run a real cycle without these

### Port the remaining screens off mock data
The database is live and screens read live data.

- [x] `/scoreboard` — reviewer progress
- [x] `/rankings` — calibrated ranking and live pairwise assignment generator
- [x] `/cycles`, `/import`, `/team`
- [x] `/grade` — grading queue, dynamic round rubrics, saving reviews to Postgres
- [x] `/compare` — name-blind pairwise queue and submitting comparisons to Supabase
- [x] `/home` — admin overview counts and the attention list
- [x] `/applicants` — table, detail drawer, advance/accept/reject (writes an
      `application_events` audit row on each move)
- [x] `/member` — a member's own queue
- [x] `/apply` — the applicant's submission form
- [x] `/progress` — the applicant's timeline
- [x] Delete `client/src/mock/` once nothing imports it

### File storage
Documents are recorded in the `documents` table, stored in private Supabase Storage buckets, and served via signed URLs with role-restricted access.

- [x] Create the Supabase Storage bucket
- [x] Bucket policies matching the table's rules — a member may fetch
      `name_blocked_resume` and nothing else
- [x] Upload from the application form, writing the `documents` row
- [x] Serve via signed URLs rather than public links
- [x] Decide whether name-blocking stays applicant-supplied or becomes automatic
      (applicant supplies redacted copy on submission; synthetic tooling generates test sets)

### Demographics collection (removed)
Removed 2026-09-18: the form questions, the `/demographics` screen and the `demographics`
table are gone (`20260918000000_drop_demographics.sql`). The items below are history.

- [x] Add an optional, clearly-labelled demographics section to the application form
- [x] Write to the `demographics` table on submit
- [x] Keep the "self-reported and optional" promise visible on the form itself

---

## 2. Needed for a real cycle

### Coffee chat grouping
Rules, tables, and group generators exist (`pnm_groups`, `pnm_group_members`, `pnm_group_hosts`, `generate_pnm_groups`).

- [x] Group generator: max 5 per group, single-pool first, `mixed` only for leftovers
- [x] Group showcase generator (same tables)
- [x] Manual group reassignment and presence tracking

### Email
Nothing sends mail. `cycles.decisions_release_at` currently does nothing.

- [ ] Interview invitations
- [ ] Reminders to graders who are behind
- [ ] Decision letters on release
- [ ] Staff invitations from `/team` (today an admin sends the link by hand)

### Reviewer assignment beyond the resume round
`/rankings` generates pairwise assignments for the application round. Interview rounds have
no assignment UI — `review_assignments` is populated only by seed data.

- [ ] Assign reviewers for coffee chat, showcase, and final round
- [ ] Port the pairwise assignment generator itself off mock

---

## 3. Correctness and hygiene

- [x] **Consolidate schema & backend layout.** Consolidated authoritative schema, migrations, seed, and tests under `backend/`, and removed duplicate draft schemas.
- [ ] Reconcile `additional_comments`: a column on `Application` in the frontend, a
      question row in the database
- [ ] The `fun` question exists in the database but the application form does not ask it
- [ ] `applicant_pool` is derived from `grad_year` in the frontend helper and stored as a
      column in the database — the frontend copy should go
- [~] Tests exist now — 308 client and 409 Worker unit/integration tests, adversarial
      harnesses, and 17 SQL suites (15 run by CI). Still thin on the Bradley-Terry solver
      and the coverage-component logic, where a silent bug would be most costly: the
      solver has no convergence test against a known closed-form answer
- [x] CI on every PR — `.github/workflows/ci.yml` runs four jobs: lint/build/tests plus
      the adversarial suite; `schema.sql` against a throwaway Postgres for the security and
      cascade suites; a migration-apply check against the base branch's schema; and a
      schema-drift check that builds the database both ways and diffs them
- [x] `.env.example` at the repo root (db/backend tooling) and in `client/` (Vite browser
      vars)
- [ ] `exceljs` has a moderate advisory; npm's suggested fix is a downgrade to 3.4.0,
      which is worse. Revisit when upstream patches

---

## 4. Operational

- [x] **Supabase free tier pauses after ~1 week of inactivity.** A keepalive heartbeat
      (`.github/workflows/supabase-keepalive.yml`) pings the database every 3 days between
      cycles; needs the repo secrets set (see `docs/MAINTAINER_RUNBOOK.md` §5)
- [x] Deployed — one Cloudflare Worker serves both the API and the client bundle
      (`.github/workflows/deploy-cloudflare.yml` applies pending migrations first, then
      builds, deploys and smoke-tests). Origins are listed in `wrangler.jsonc`
- [ ] Email confirmation must stay on in Supabase Auth: an imported application links
      itself to whoever signs up with its address, and confirmation is what proves they own
      that inbox
- [ ] Decide whether to enable the staff email domain rule. The mechanism is built and
      tested but switched off — `staff_email_domains` is empty, so any address can hold a
      staff role if an admin grants it
- [ ] Delete the `Winter 2027 Recruitment` cycle when it is no longer useful; it was
      created to test the cycle switcher and holds no applicants
- [ ] Clear the development seed data before a real cycle opens (see `db/README.md`)

---

## Done this cycle of work

- [x] Postgres schema, 20 tables, RLS on every one (since the authorization move, with no
      policies — a deny-everything backstop behind the Worker's rules)
- [x] Supabase Auth; signing up cannot grant a club role (the staff allowlist was retired
      in `20261002000000_retire_staff_allowlist.sql` — admins promote existing accounts)
- [x] Name-blind resume round, per cycle (enforced in the database at the time; since
      the authorization move it is `namesVisible` in the Worker)
- [x] Spreadsheet import with column mapping and all-or-nothing validation
- [x] Cycle lifecycle: create, switch, advance, with prompts and rubric inherited
- [x] All scoring moved to Postgres, verified numerically identical to the old
      TypeScript implementation
- [x] Team screen with roster and invitations
