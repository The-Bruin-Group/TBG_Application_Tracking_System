# Backend Service Migration

Migrating the ATS from a **Supabase-direct** architecture (the browser talks to Postgres
directly, guarded only by RLS) to a **FastAPI backend** that is the sole database writer,
with the browser holding only a session token.

- **Branch:** `feat/backend-service-migration` (based on `origin/main` @ `364ec4c`)
- **Status:** applicant + admin + member write paths migrated and CI-verified; cleanup pass complete; reads and remaining staff writes not yet started.

---

## Why we're doing this

The Supabase-direct model made RLS the entire security perimeter: the browser holds a
database credential (the anon key) and **101 RLS policies** are all that stand between any
user and every row. That drove four problems — policy sprawl as features grow, a breach-sized
blast radius for any one policy bug, no server-side home for secrets, and non-atomic
multi-table writes done from the client. Moving the trust boundary up into a backend fixes all
four at once: the DB moves behind the service, authorization becomes typed and testable, and
writes become atomic transactions.

## Target architecture

```
Browser (client/)  ──JWT──▶  FastAPI (server/)  ──impersonated txn──▶  Postgres (db/)
   React + Vite            sole DB writer            RLS + triggers as
   holds session token     app_backend role         real defense-in-depth
```

- **Supabase stays** as Postgres + Auth + Storage. The service *verifies* the Supabase JWT; login/session are unchanged.
- The service connects as a dedicated **`app_backend`** role (`NOBYPASSRLS`, non-owner) and **impersonates the caller per-transaction** — `set_config('request.jwt.claims'/'request.jwt.claim.sub', …, true)` + `SET LOCAL ROLE authenticated` — so the existing RLS policies and guard triggers enforce on backend writes too, keyed to the real principal via `auth.uid()`.
- **Every mutation is one atomic transaction** with parameterized SQL. Identity (`actor_id`, `reviewer_id`, …) is always sourced from `auth.uid()` in-SQL, never from the request body.

## Repository layout

| Dir | Was | Role |
|---|---|---|
| `client/` | `frontend/` | React + Vite app (holds only a session token) |
| `server/` | *(new)* | FastAPI service — the sole DB writer |
| `db/` | `backend/` | Postgres schema, migrations, RLS, tests (source of truth) |

---

## What's done

All slices below are committed on `feat/backend-service-migration` and **CI-green** (both the
Client Build & Adversarial suite and the PostgreSQL Schema & RLS Security suite). Each slice
followed the same gate: **build → schema-drift + security re-audit → commit → push → CI**.

| Slice | Commit | Scope |
|---|---|---|
| **1** | `30a9f9b` | Create endpoint `POST /api/applications` — atomic 5-table write (fixes the old non-transactional client multi-write). Repo renamed `backend/→db/`, `frontend/→client/`. Cloudflare Pages SPA fallback + build notes. |
| **1.5** | `30a9f9b` | **Auth-context.** `app_backend` role + per-request impersonation; `protect_application_insert`/`protect_application_stage_status` rewritten **fail-closed** for a NULL principal (migration `034`, mirrored into `schema.sql`). Input caps + body-size middleware, `EmailStr`/UUID validation, non-root Dockerfile. |
| **2** | `f64872e` | Update endpoint `PATCH /api/applications/{id}`. Standing locked after submit (422), cycle-closed → 403, leak-free 404. Shared logic extracted to `services/_common.py`. UI: `standing` field disabled on edit. |
| **3** | `7c8f964` | Admin actions — `POST /api/applications/{id}/advance` and `…/status`. First staff write path; admin gating via `current_role_is('admin')` **before any write**, fail-closed trigger backstop; members genuinely blocked. |
| **4** | `3859ddc` | Member grading — `PUT /api/reviews` and `POST /api/pairwise/comparisons/{id}/submit`. `reviewer_id` sourced from `auth.uid()` (closes an identity-spoofing gap); winner validated ∈ {a,b}; DoS caps on `scores`/`note_fields` jsonb. |

**Migrated client functions:** `createApplication`, `updateApplication`, `advanceStage`,
`setStatus`, `saveReview`, `submitPairwiseComparison` — all repointed to the service with
**unchanged signatures**, so their call sites were untouched.

**Roles exercised:** applicant (self-writes), admin (stage/status), member/reviewer (grading) —
all enforced by RLS + fail-closed triggers under impersonation.

---

## Completed — Cleanup pass

Cleared the non-blocking backlog accumulated across Slices 1–4:

- **A. Centralized DB-error → 4xx mapping** across all write endpoints (`handle_db_errors` context manager + FastAPI exception handlers): `UniqueViolation→409`, `ForeignKeyViolation→422`, `CheckViolation→422`, `NotNullViolation→422`, `InsufficientPrivilege→403`, `DataError→422`.
- **B. Guard explicit-`null` PATCH fields** (model validator on `ApplicationUpdatePayload` strictly rejecting explicit `null` on required non-null profile fields with 422).
- **C. Reconcile reviews score-range (1–5)** (strict before-validator preventing boolean coercion and enforcing integer 1–5 or null matching `check_review_scores` trigger).
- **D. Sweep stale `frontend/src/…` path comments** $\to$ `client/src/…`.
- **E. Add missing `load_application` and helper type hints** (`UUID | str`).

---

## What's next

### 1. Remaining write paths
Fragmented and smaller than the ones done. Each is a copy of the established pattern
(impersonated atomic transaction, identity from `auth.uid()`, RLS-gated):

- `attendance.ts` — check-in writes (2)
- `referrals.ts` — referral writes (2)
- `team.ts` — admin team management (3)
- `deliberation.ts` — 6 direct writes + 7 RPCs (largest/messiest; scope carefully)
- **Pairwise assignment bulk-insert** (`pairwise.ts` ~456) — comparison generation (admin/system)
- `groups.ts` RPCs — group generation/assignment
- **Batch admin RPCs** (`batch_advance_candidates`, `batch_set_candidate_status`) — already
  `SECURITY DEFINER` in Postgres; migrating them is a thin passthrough (low value, do late).

### 2. Reads (largest remaining category, lowest risk)
Every `list*`/`get*` across `client/src/api/*.ts` moved behind the service, domain-by-domain.
Mechanical; do as a batch after the writes. Consider generating a typed client from the
service's OpenAPI (`openapi-typescript` via the `gen:api` script already added) so the
frontend types are derived, not hand-synced.

### 3. Deferred data-integrity slice (decided: defer)
Now that the backend is the sole writer, replace values carried over verbatim from the old client:

- `documents.byte_size` — real size (needs the server-side upload flow) instead of the placeholder constants.
- `application_responses.word_count` — make DB-computed (generated column/trigger) instead of client/service-trusted.
- `demographics.school` — add an `'undisclosed'` enum sentinel + DB default; stop recording non-answers as "Letters & Science".
- `application_events` — add an append-only (no `UPDATE`/`DELETE`) trigger.
- Demographics partial-data gate — persist `race_ethnicity`/`first_gen`-only submissions (currently dropped for parity).

### 4. Security follow-ups (need their own analysis)
- **`protect_users_*` fail-closed.** The `users`-table guard triggers still carry the
  `auth.uid() is not null` escape hatch (the same class Slice 1.5 fixed for `applications`).
  **Do not blind-rewrite:** `handle_new_user` runs during signup with `auth.uid()` NULL and sets
  role from the staff allowlist — a naive fail-closed change could break staff auto-provisioning.
  Requires analyzing the signup/allowlist path first.
- Consider whether the 101 RLS policies can be **consolidated** once every path is server-owned
  (keep them as defense-in-depth; simplify only post-cutover).

### 5. File uploads
Move document uploads behind the service (or backend-minted scoped signed URLs) — currently
still client-direct to Supabase Storage. Prerequisite for the real `byte_size` fix.

### 6. Cutover / infrastructure (do last, once the client no longer touches Postgres)
- Deploy `server/` (container; `uvicorn`+`gunicorn`) and point the client's `VITE_API_URL` at it.
- Deploy `client/` to **Cloudflare Pages** (build `npm run build`, output `client/dist`, env `VITE_API_URL`; `_redirects` SPA fallback already added; `vercel.json` now redundant).
- **Provision `app_backend`** in the live DB: `GRANT CONNECT`, set a password, wire `DATABASE_URL` to the 6543 transaction pooler.
- Move Postgres to **private networking**; **revoke the anon key's table grants** so the browser truly cannot reach the DB.
- Retire/repoint the Google Forms webhook + Drive sync (planned to be dropped in favor of in-ATS submission).

---

## How the migration runs (conventions)

- **Per-slice gate:** builder implements → schema-drift + security monitors re-audit the diff →
  commit + push to `feat/backend-service-migration` only if both are GO with 0 must-fix → watch
  CI to green. CI's `database-rls-verification` job is the real proof the DDL + RLS apply
  (there is no local Postgres in the build environment).
- **Dual-schema rule:** any schema change goes in a numbered `db/migrations/NNN_*.sql` **and** is
  mirrored into `db/schema.sql` (CI applies `schema.sql`).
- **Local verification available now:** `npm run lint`, `npm run build`, `npm run test` (client +
  adversarial); server `ruff` + `pytest` unit tests. Integration tests are marked and need a
  superuser Postgres connection (`pytest -m integration`).
