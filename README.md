# The Bruin Group — Applicant Tracking System

A recruitment ATS for The Bruin Group. It runs a cohort of applicants through a
multi-round funnel — resume review, coffee chats, group showcase, final round, decision —
and turns many overlapping, partial reviews into a defensible ranking.

The distinguishing idea is that **fairness is enforced in the database, not the browser.**
Reviewer name-blinding, admin-only demographics, and role separation are Postgres
row-level security policies, so what a signed-in user can read is decided by the server —
never by client-side filtering that a devtools tab can undo.

## What it does

- **Name-blind resume review** — during the first round, members read applications with
  name, email, and phone nulled out at the database. Identity is revealed automatically
  once the cycle advances to the coffee chat.
- **Pairwise ranking** — the resume round is decided by picking the stronger of two
  applications; a Bradley-Terry fit turns those comparisons into a ranking with a
  per-candidate uncertainty, so not every member has to read every file.
- **In-database scoring** — reviewers score each round's rubric categories 1–5; means,
  completeness, and reviewer calibration are computed in Postgres so a number never
  disagrees with itself across screens or exports.
- **Referrals** — each staff member may write one endorsement per cycle for a candidate,
  visible to the whole team during the application round.
- **Cycles** — one live recruiting season at a time, with its own prompts and rubric;
  admins can view past cycles without disturbing the live one.
- **Application designer** — an admin defines a cycle's written prompts on the Application
  screen (add, edit, reorder, remove, set required/scored/word-limit); applicants answer
  them in-app. Applications are collected only through the app — no external forms or
  spreadsheet import.
- **Demographics** — cohort composition at every round, served from an admin-only table.

## Tech stack

- **Client** — React 19, TypeScript, Vite, Tailwind CSS v4, React Router. Served as static
  assets by the Worker.
- **Server** — a Cloudflare Worker (TypeScript, [Hono](https://hono.dev)) that also serves
  the client bundle. Being introduced incrementally as the sole DB writer behind a typed,
  Zod-validated, authorized API: writes for applications, attendance, deliberation, groups,
  pairwise, referrals, reviews, and team already route through it. It verifies the Supabase
  JWT and forwards it so Postgres RLS evaluates as the caller. Reads still go
  direct-to-Postgres for now.
- **Database** — Supabase: Postgres, Auth, and row-level security. RLS remains the
  authorization backstop during the migration.

## Roles & access

Three roles, enforced by database policy:

| | applicant | member | admin |
| --- | :---: | :---: | :---: |
| Own application | ✓ | | ✓ |
| Applicant roster | | ✓ | ✓ |
| Applicant names during resume round | | roster only¹ | ✓ |
| Demographics | | **no** | ✓ |
| Grading queue | | own assignments | all |
| Cycles, import, team | | | ✓ |

¹ Members see applicant names on the Applicants roster, but the **pairwise
comparison that decides the resume-round ranking is name-blind** — candidates
appear there as stable pseudonyms (`Candidate 4F2A`); the Worker withholds names for
that round (`namesVisible` in `server/src/authz/policies.ts`). Demographics stay
admin-only throughout.

Anyone may sign up; an account with no staff-allowlist entry is an applicant and can reach
exactly one record — their own application. Staff roles are granted on the Team screen.

## Recruitment funnel

```
Application → Coffee Chat → Group Showcase → Final Round → Decision
```

Defined once in `client/src/types/index.ts` and derived by every screen. An applicant's
`stage` (where one person is) and a cycle's `current_stage` (what the club is working on as
a whole) are distinct.

## Getting started

```bash
npm install
npm run dev        # http://localhost:5173
```

Create `client/.env.local` from `client/.env.example` with your Supabase project
credentials (Settings → API):

```
VITE_SUPABASE_URL=https://<project>.supabase.co
VITE_SUPABASE_ANON_KEY=<anon key>
```

The URL must be the bare project root — no path, no trailing slash. The anon key is public
by design; every table is behind row-level security. Database setup, migrations, and seed
data are covered in [`db/README.md`](db/README.md).

## Project structure

```
db/                The database as source of truth
  schema.sql     Full current schema — a fresh database needs only this
  seed.sql       Development applicants
  migrations/    Ordered deltas for already-deployed databases
  tests/         SQL RLS assertions and adversarial security suites
server/            Cloudflare Worker backend (Hono; sole DB client, incremental migration)
  src/
    index.ts     Worker entry: CORS, routing, static-asset fallback
    middleware/  JWT verification and role guards
    lib/         Supabase client + request-body validation helpers
    routes/      One router per resource
    types.ts     Zod request/response schemas + shared types
client/src/        React + Vite frontend
  api/           API layer (direct Postgres reads; writes moving to server/)
  lib/           Supabase client + server API helper
  types/         Domain types (snake_case, matching the database)
  context/       Session (auth) and Cycle state
  components/    Layout, drawers, shared UI primitives
  pages/         One file per screen
  __tests__/     Node test suites
docs/            Design system, roadmap, test infra
```

## Testing

```bash
npm test               # client suites + adversarial security harnesses
npm run test:client    # Node test runner (client/src/__tests__)
npm run build          # tsc + vite — the type-check and bundle gate
npm run db:test        # re-runs RLS policies per role against $DATABASE_URL
```

The RLS suite checks for privilege escalation, PII unmasking, and score leakage. The
approach is written up in [`docs/TEST_INFRA.md`](docs/TEST_INFRA.md).
