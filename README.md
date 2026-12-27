# The Bruin Group — Applicant Tracking System

A recruitment ATS for The Bruin Group. It runs a cohort of applicants through a
multi-round funnel — resume review, coffee chats, group showcase, final round, decision —
and turns many overlapping, partial reviews into a defensible ranking.

The distinguishing idea is that **fairness is enforced on the server, not the browser.**
Reviewer name-blinding and role separation are rules in the
Worker (`server/src/authz/`), which answers every request — so what a signed-in user can
read is decided by the server, never by client-side filtering that a devtools tab can undo.
The browser has no access to the database at all.

## What it does

- **Name-blind resume review** — during the first round, members read applications with
  name, email, and phone withheld by the Worker. Identity is revealed automatically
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
- **Sessions, groups and interviews** — candidates sign up for session and interview times;
  admins draw groups, check people in, and add make-ups.
- **Deliberation** — one screen per candidate with scores, notes and a Yes/No vote, from
  which admins decide, then preview and send the decision emails.
- **Form builder** — an admin edits a cycle's application form in place on the Application
  Form screen (steps, standard fields, and questions of several types); applicants fill it
  in at `/apply`.

## Tech stack

- **Client** — React 19, TypeScript, Vite, Tailwind CSS v4, React Router. Served as static
  assets by the Worker.
- **Server** — a Cloudflare Worker (TypeScript, [Hono](https://hono.dev)) that also serves
  the client bundle. Every read and write goes through its typed, Zod-validated API: it
  verifies the Supabase JWT, decides what the caller may do (`server/src/authz/`), and
  then talks to Postgres with the service key.
- **Database** — Supabase: Postgres, Auth and Storage. The browser uses Supabase only to
  sign in and to upload to signed URLs the Worker hands out; the `anon` and
  `authenticated` roles have no access to schema `public`. RLS stays on for every table,
  with no policies, as a backstop.

## Roles & access

Three roles, enforced by the Worker:

| | applicant | member | admin |
| --- | :---: | :---: | :---: |
| Own application | ✓ | | ✓ |
| Applicant roster | | ✓ | ✓ |
| Applicant names during resume round | | roster only¹ | ✓ |
| Grading queue | | own assignments | all |
| Cycles, application form, team | | | ✓ |

¹ Members see applicant names on the Applicants roster, but the **pairwise
comparison that decides the resume-round ranking is name-blind** — candidates
appear there as stable pseudonyms (`Candidate 4F2A`); the Worker withholds names for
that round (`namesVisible` in `server/src/authz/policies.ts`).

Anyone may sign up. Every new account is an applicant and can reach exactly one record:
their own application. An admin grants staff roles on the Team screen.

## Recruitment funnel

```
Application → Coffee Chat → Showcase & Final Round → Decision
```

Defined once in `client/src/types/index.ts` and derived by every screen. An applicant's
`stage` (where one person is) and a cycle's `current_stage` (what the club is working on as
a whole) are distinct. Group Showcase and Final Round are one round, stored as `group_showcase`
on both; `final_round` only marks the interviews' own reviews, rubric and staff sign-ups.

## Getting started

```bash
npm install
npm run dev:api    # the Worker, on http://localhost:8787
npm run dev        # in a second terminal: http://localhost:5173
```

The dev server passes `/api` calls to the Worker, which needs its own secrets: see
[Local Worker Development](docs/MAINTAINER_RUNBOOK.md#local-worker-development).

Create `client/.env.local` from `client/.env.example` with your Supabase project
credentials (Settings → API):

```
VITE_SUPABASE_URL=https://<project>.supabase.co
VITE_SUPABASE_ANON_KEY=<anon key>
```

The URL must be the bare project root — no path, no trailing slash. The anon key is public
by design: it only reaches Supabase Auth, since browser roles have no access to the database. Database setup, migrations, and seed
data are covered in [`db/README.md`](db/README.md).

## Project structure

```
db/                The database as source of truth
  schema.sql     Full current schema — a fresh database needs only this
  seed.sql       Intentionally empty (see db/README.md)
  migrations/    Ordered deltas for already-deployed databases
  tests/         SQL grant, role and lifecycle suites
server/            Cloudflare Worker backend (Hono; the only database client)
  src/
    index.ts     Worker entry: CORS, routing, static-asset fallback
    middleware/  JWT verification (ES256 via the project JWKS, or HS256), rate limits
    authz/       Who may do what: pure functions over the actor and the rows
    data/        The only place the service-role client is held
    routes/      One router per resource
    lib/         HTTP helpers, outbound email
    types.ts     Zod request/response schemas + shared types
client/src/        React + Vite frontend
  api/           Typed fetch wrappers over the Worker's API — no database access
  lib/           Auth-only Supabase handle, server API helper, shared queries
  types/         Domain types (snake_case, matching the database)
  context/       Session (auth) and Cycle state
  components/    Layout, drawers, shared UI primitives
  pages/         One file per screen
  __tests__/     Node test suites, including the architecture boundaries
docs/            Architecture, maintainer runbook, design system, roadmap, test infra
```

## Testing

```bash
npm test               # client and Worker suites
npm run test:client    # Node test runner (client/src/__tests__)
npm run build          # bundles the Worker, then type-checks and builds the client
npx tsc --noEmit -p server/tsconfig.json   # type-checks the Worker
npm run db:test        # checks browser roles reach nothing, against $DATABASE_URL
```

The SQL suites check that browser roles can read, write and call nothing, and that the
database functions the Worker uses behave. The
approach is written up in [`docs/TEST_INFRA.md`](docs/TEST_INFRA.md).
