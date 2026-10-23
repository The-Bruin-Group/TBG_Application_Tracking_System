# Project: The Bruin Group ATS — Database Security Hardening, Live Portal & Mock Elimination

> **Scope note.** Everything below the Architecture section is the original
> milestone plan for this work (M1–M6), kept as a record of what was asked for and
> in what order. Its statuses, contracts and file lists describe the system as it
> was *planned*, not as it stands: the authorization move (stages 1–4d, September
> 2026) retired the RLS policies they refer to, and `demographics` was dropped on
> 2026-09-18. For the system as it is, read the Architecture section here, then
> [`README.md`](../README.md) and [`ROADMAP.md`](ROADMAP.md).

## Architecture
The Bruin Group ATS is a multi-role recruitment management application. The frontend is Vite + React + TypeScript + Tailwind CSS. It is served — together with the API — by a single **Cloudflare Worker** (`server/`, TypeScript + Hono) sitting in front of **PostgreSQL on Supabase**. Hosting is that one Worker, deployed with `wrangler deploy` (see `docs/MAINTAINER_RUNBOOK.md`).

**Authorization is the Worker's, not the database's.** The browser has no access to schema `public`: `anon` and `authenticated` hold no table, view, sequence or function privilege, and no `USAGE` on the schema itself. Every read and write goes through the Worker, which verifies the Supabase JWT, reads the caller's app role from `public.users`, decides what they may do (`server/src/authz/`), and then talks to Postgres with the service key. RLS stays ENABLED on every table with **no policies at all** — with none, RLS lets nothing through, so a table granted to a client role by mistake would still read no row and change none.

- **Frontend Architecture**:
  - `src/App.tsx`: Role-gated routing (`applicant`, `member`, `admin`), dynamic home routing (`HOME_BY_ROLE`), navigation protection (`RequireRole`, `ADMIN_ONLY`).
  - `src/components/AppLayout.tsx`: Role-specific navigation menus (`NAV_BY_ROLE`).
  - `src/api/`: typed fetch wrappers over the Worker's API (`applications.ts`, `reviews.ts`, `scoring.ts`, `pairwise.ts`, `cycles.ts`, `team.ts`, `overview.ts`, …). No module here touches Postgres, and `client/src/__tests__/architecture.test.ts` fails the build if one tries.
  - `src/lib/supabase.ts`: the client's only `createClient`, exporting `{ auth: client.auth }` and nothing else — sign-in and signed uploads, no database surface.
  - `src/pages/`: Role-specific view components (`AdminHome`, `MemberHome`, `ApplicationForm`, `ApplicantProgress`, `Applicants`, `Cycles`, `Team`, `ApplicationCompare`, `GradingScreen`, `Deliberation`, etc.).
- **Backend Architecture**:
  - Cloudflare Worker (`server/src/`, Hono): CORS + JWT verification (`middleware/auth.ts`), actor resolution (`authz/actor.ts`), rules as pure functions (`authz/policies.ts`, `authz/phase.ts`), one router per resource under `routes/`, Zod-validated request bodies, and `data/` as the only holder of the service-role client. Bundled to `dist/worker.js`; also serves the client bundle as static assets.
  - PostgreSQL schema (`db/schema.sql`, `db/migrations/`): 20 tables, 14 enums, 2 scoring views (`review_scores`, `application_scores`; a third, `reviewer_applications`, was dropped in stage 4 of the authorization move), 55 functions, triggers, and RLS enabled with no policies.
  - Role model: 3 discrete roles (`applicant`, `member`, `admin`) governed by `users.role`. Staff roles are granted by promotion on the Team screen; the email allowlist was retired in `20261002000000_retire_staff_allowlist.sql`.
  - Name blindness: candidate PII is withheld from the grading and deliberation surfaces while the application's own cycle is at stage `application` — `namesVisible` in `server/src/authz/policies.ts`. Members see names on the Applicants roster by design; the pairwise comparison that decides the resume-round ranking is blind.
  - Demographics: removed on 2026-09-18 (`20260918000000_drop_demographics.sql`). The table, its four enum types, the application-form questions and the admin screen are all gone.

## Feature Inventory
| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| 1 | R1.1: Role Escalation Protection | Non-admin users & new sign-ups cannot alter role or self-assign member/admin | M1 | ORIGINAL_REQUEST §R1 |
| 2 | R1.2: Name-Blindness in Resume Round | Reviewers during Round 1 receive masked names/emails/phones and name-blocked resumes only | M1 | ORIGINAL_REQUEST §R1 |
| 3 | R1.3: Demographic Isolation | `demographics` table and queries restricted strictly to admin role | M1 | ORIGINAL_REQUEST §R1 |
| 4 | R1.4: Review Queue Isolation | Members can only read/score assigned applications; score views restricted to staff | M1 | ORIGINAL_REQUEST §R1 |
| 5 | R1.5: Application Stage/Status Protection | Non-admin applicants cannot mutate stage/status/pool prior to or after submission | M1 | ORIGINAL_REQUEST §R1 |
| 6 | R1.6: Security Hardening Migration 009 | Consolidate and apply migration 009 for score views, reviews write RLS, event logging | M1 | ORIGINAL_REQUEST §R1 |
| 7 | R2.1: Live Admin Dashboard (/home) | Live Supabase queries for recruitment funnel counts, reviewer progress, attention blockers | M2 | ORIGINAL_REQUEST §R2 |
| 8 | R2.2: Live Member Dashboard (/member) | Live Supabase queries for member timeline, Round 1 pairwise queue, interview grading queue | M2 | ORIGINAL_REQUEST §R2 |
| 9 | R3.1: Live Application Form (/apply) | Dynamic cycle prompts, candidate info, essay responses, documents, optional demographics, event logging | M3 | ORIGINAL_REQUEST §R3 |
| 10 | R3.2: Live Applicant Progress (/progress) | Live candidate status, stage milestones, zero score/reviewer leakage | M3 | ORIGINAL_REQUEST §R3 |
| 11 | R4.1: Admin Demographics Screen (/demographics) | Dedicated Admin-only screen and route displaying live aggregated metrics per funnel stage | M4 | ORIGINAL_REQUEST §R4 |
| 12 | R4.2: Demographics API & Aggregation | Live demographic aggregation query/RPC per stage across gender, race/ethnicity, first-gen, school | M4 | ORIGINAL_REQUEST §R4 |
| 13 | R5.1: Elimination of Mock References | Refactor all 5 mock-dependent files (`AdminHome`, `MemberHome`, `ApplicationForm`, `ApplicantProgress`, `ApplicationDrawer`) | M5 | ORIGINAL_REQUEST §R5 |
| 14 | R5.2: Mock Directory Removal & Build Verification | Delete `client/src/mock/` entirely and verify `npm run build` succeeds cleanly with zero errors | M5 | ORIGINAL_REQUEST §R5 |
| 15 | R6.1: Automated SQL RLS Test Suite | Automated SQL verification script testing RLS across applicant, member, and admin roles | M6 | ORIGINAL_REQUEST §R6 |
| 16 | R6.2: Adversarial Penetration & Security Audit | Independent adversarial audit of RLS bypasses, privilege escalation, PII unmasking, and frontend security | M6 | ORIGINAL_REQUEST §R6 |

## Milestones
| # | Name | Scope | Dependencies | Status |
|---|------|-------|-------------|--------|
| M1 | Database Security Hardening & SQL Verification Suite | Create `db/migrations/009_security_hardening.sql`, update `db/schema.sql`, create SQL RLS test suite `db/tests/test_rls_security.sql` | none | DONE |
| M2 | Live Database Dashboards (/home & /member) | Implement live queries in `api/applications.ts` / `api/overview.ts`, refactor `pages/AdminHome.tsx` and `pages/MemberHome.tsx` | M1 | DONE |
| M3 | Live Database Applicant Portal (/apply & /progress) | Implement live dynamic prompts, application submission, demographics write, progress portal in `pages/ApplicationForm.tsx` and `pages/ApplicantProgress.tsx` | M1 | PLANNED |
| M4 | Admin Demographics Screen (/demographics) | Create `api/demographics.ts`, create `pages/Demographics.tsx`, register route in `App.tsx` and `AppLayout.tsx` | M1 | DONE |
| M5 | Mock Elimination & Clean Build Verification | Refactor `ApplicationDrawer.tsx`, delete `client/src/mock/`, verify zero mock references, run `npm run build` | M2, M3, M4 | PLANNED |
| M6 | End-to-End Adversarial Security & Quality Audit | Comprehensive penetration testing of RLS, role escalation, demographic isolation, name-masking, and audit report generation | M1, M5 | PLANNED |

## Interface Contracts

### M1: Database Security Contracts
- `review_scores` view: `WHERE is_staff()` — accessible only by `member` and `admin` roles. *(Since stage 4 of the authorization move only the Worker reads it and decides who sees scores; the filter was removed.)*
- `application_scores` view: built on `review_scores` — accessible only by staff. *(Same as above: the Worker's rule now.)*
- `demographics` table: SELECT policy `current_role_is('admin')`. INSERT/UPDATE policy `applicant_id = auth.uid()` for own application. *(Dropped in stage 4 of the authorization move; the Worker's `demographicsVisibleTo` decides.)*
- `reviewer_applications` view: masks `first_name`, `middle_name`, `last_name`, `email`, `phone` with NULL when `stage = 'application'` and user is not admin. *(Dropped in stage 4 of the authorization move; the Worker withholds names instead.)*
- `protect_application_stage_status` trigger: raises exception on non-admin updates altering `stage`, `status`, `pool`, or `cycle_id`. *(Dropped in stage 3 of the authorization move, when client roles lost table writes; the Worker decides who may change these, in `server/src/data/applications.ts`.)*
- `get_demographics_breakdown(p_cycle uuid)` RPC / aggregation: security definer with `current_role_is('admin')` check. *(Dropped in stage 3 of the authorization move: nothing called it, and the Worker aggregates demographics in `server/src/data/demographics.ts`.)*

### M2: Dashboards API Contracts
- `getAdminOverview(cycleId: string)`:
  - Returns `AdminOverview` containing `applicants`, `in_round`, `reviewed`, `undecided`, `graders_total`, `graders_active`, `graders_not_started`, `graders_behind`, `total_reviews`, `drafts`, `attention`.
- `listPairwiseQueue(cycleId: string, reviewerId: string, role: string)` & `listGradingQueue(...)`:
  - Returns member queue items with stage-aware navigation to `/compare` or `/grade`.

### M3: Applicant Portal API Contracts
- `getQuestions(cycleId: string)`: returns dynamic prompts for the cycle.
- `submitApplication(payload: ApplicationSubmissionPayload)`: creates or updates `applications`, `application_responses`, `documents`, `demographics`, and logs `application_events`.
- `getMyApplication(cycleId: string, applicantId: string)`: returns candidate application, documents, responses, and timeline status.

### M4: Demographics API Contracts
- `getDemographicBreakdown(cycleId: string)`:
  - Returns structured breakdown of applicants across stages (`application`, `coffee_chat`, `group_showcase`, `final_round`, `decision`) for `gender`, `race_ethnicity`, `first_gen`, and `school`.

## Code Layout
- `db/migrations/009_security_hardening.sql`: Security hardening migration.
- `db/schema.sql`: Consolidated PostgreSQL schema.
- `db/tests/test_rls_security.sql`: Automated SQL test assertions.
- `client/src/api/applications.ts`: Live application, applicant portal, and overview queries.
- `client/src/api/demographics.ts`: Live demographics aggregation queries.
- `client/src/api/reviews.ts`, `client/src/api/pairwise.ts`, `client/src/api/scoring.ts`: Member grading APIs.
- `client/src/pages/AdminHome.tsx`: Live Admin Dashboard.
- `client/src/pages/MemberHome.tsx`: Live Member Dashboard.
- `client/src/pages/ApplicationForm.tsx`: Live dynamic Application Form.
- `client/src/pages/ApplicantProgress.tsx`: Live Candidate Progress Portal.
- `client/src/pages/Demographics.tsx`: Live Admin Demographics Screen.
- `client/src/components/ApplicationDrawer.tsx`: Mock-free application drawer.
- `client/src/App.tsx`: Route configuration including `/demographics`.
- `client/src/components/AppLayout.tsx`: Navigation menu including Demographics.
- `client/src/mock/`: **DELETED** (zero remaining files).
