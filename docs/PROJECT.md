# Architecture: The Bruin Group ATS

How the app is put together. The [`README`](../README.md) says what it does, and
[`DESIGN.md`](DESIGN.md) why it is built this way, and [`ROADMAP.md`](ROADMAP.md) what is
still open.

The diagrams are one Excalidraw drawing, [`architecture.excalidraw`](architecture/architecture.excalidraw).
To change one, open that file at [excalidraw.com](https://excalidraw.com), save it back over
the original, then select the frame you changed and export it as an SVG over its picture in
[`docs/architecture/`](architecture/). Commit both.

## The system

![The browser loads the site from a Cloudflare Worker and sends every API request to it. The Worker talks to Postgres, Storage and Resend. The browser talks to Supabase directly only to sign in and to move files through links the Worker signed.](architecture/1-system.svg)

The Bruin Group ATS is a multi-role recruitment management application. The frontend is Vite + React + TypeScript + Tailwind CSS. It is served — together with the API — by a single **Cloudflare Worker** (`server/`, TypeScript + Hono) sitting in front of **PostgreSQL on Supabase**. Hosting is that one Worker, deployed with `wrangler deploy` (see `docs/MAINTAINER_RUNBOOK.md`).

**Authorization is the Worker's, not the database's.** The browser has no access to schema `public`: `anon` and `authenticated` hold no table, view, sequence or function privilege, and no `USAGE` on the schema itself. Every read and write goes through the Worker, which verifies the Supabase JWT, reads the caller's app role from `public.users`, decides what they may do (`server/src/authz/`), and then talks to Postgres with the service key. RLS stays ENABLED on every table with **no policies at all** — with none, RLS lets nothing through, so a table granted to a client role by mistake would still read no row and change none.

## A request

![A request passes six checks in order: token, rate limit, account, input shape, access rules, database constraints. Each can refuse it with its own status code.](architecture/2-request.svg)

The access decision is the fifth step, in `server/src/data/` and `server/src/authz/`. What
the browser hides or redirects is only for convenience.

## A recruiting cycle

![Four rounds: Application, Coffee Chat, Showcase and Final Round, Decision. Each runs through four phases: Setup, Grading, Deliberation, Closed.](architecture/3-cycle.svg)

The round and phase are columns on `cycles`, and each application has its own `stage` and
`status`. Advancing a candidate and moving the cycle on are separate actions.

## The data

![Cycles and users each have many applications. Around them sit the tables for cycle setup, what applicants sent, how staff judged them, and round-day logistics. Rankings and scores are computed from those tables on read.](architecture/4-data.svg)

This groups the tables rather than listing every column. `db/schema.sql` is the full
definition, and the [database guide](../db/README.md) explains its choices.
`staff_email_domains` is left out: it is empty and unused for now.

## Files

![The Worker signs a link for one path, and the browser uploads straight to Storage. Submitting copies the drafts into the application's folder. Reading works the same way, with a permission check before the link is signed.](architecture/5-files.svg)

## Delivery

![A pull request runs CI. Merging to main applies migrations, deploys the Worker and smoke-tests it. A failed migration stops the deploy.](architecture/6-delivery.svg)

The [runbook](MAINTAINER_RUNBOOK.md#9-cloudflare-worker--supabase-production-deployment-guide)
has the steps and the secrets.

## Where the code is

- **Frontend Architecture**:
  - `src/App.tsx`: Role-gated routing (`applicant`, `member`, `admin`), dynamic home routing (`HOME_BY_ROLE`), navigation protection (`RequireRole`, `ADMIN_ONLY`).
  - `src/components/AppLayout.tsx`: Role-specific navigation menus (`NAV_BY_ROLE`).
  - `src/api/`: typed fetch wrappers over the Worker's API (`applications.ts`, `reviews.ts`, `scoring.ts`, `pairwise.ts`, `cycles.ts`, `team.ts`, `overview.ts`, …). No module here touches Postgres, and `client/src/__tests__/architecture.test.ts` fails the build if one tries.
  - `src/lib/supabase.ts`: the client's only `createClient`, exporting `{ auth: client.auth }` and nothing else — sign-in and signed uploads, no database surface.
  - `src/pages/`: Role-specific view components (`AdminHome`, `MemberHome`, `ApplicationForm`, `ApplicantProgress`, `Applicants`, `Sessions`, `Groups`, `CheckIn`, `Interviews`, `GradingScreen`, `Deliberation`, etc.).
- **Backend Architecture**:
  - Cloudflare Worker (`server/src/`, Hono): CORS, JWT verification (`middleware/auth.ts`) and a request limit per account (`middleware/rateLimit.ts`), actor resolution (`authz/actor.ts`), rules as pure functions (`authz/policies.ts`, `authz/phase.ts`), one router per resource under `routes/`, Zod-validated request bodies, and `data/` as the only holder of the service-role client. Bundled to `dist/worker.js`; also serves the client bundle as static assets.
  - PostgreSQL schema (`db/schema.sql`, `db/migrations/`): tables, enums, two scoring views (`review_scores`, `application_scores`), functions and triggers, with RLS enabled and no policies.
  - Role model: 3 discrete roles (`applicant`, `member`, `admin`) governed by `users.role`. Staff roles are granted by promotion on the Team screen; the email allowlist was retired in `20261002000000_retire_staff_allowlist.sql`.
  - Name blindness: candidate PII is withheld from the grading and deliberation surfaces while the application's own cycle is at stage `application` — `namesVisible` in `server/src/authz/policies.ts`. Members see names on the Applicants roster by design; the pairwise comparison that decides the resume-round ranking is blind.
