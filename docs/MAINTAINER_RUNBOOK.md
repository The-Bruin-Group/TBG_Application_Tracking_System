# Maintainer & Tech Lead Runbook: The Bruin Group ATS

This runbook serves as the operational guide for incoming Tech Directors, Tech Leads, and software engineers maintaining The Bruin Group Applicant Tracking System (ATS).

---

## 1. System Architecture & Core Philosophy

The Bruin Group ATS runs as a **single Cloudflare Worker in front of Supabase**:
* **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4. Built to `client/dist` and served as static assets by the Worker (SPA fallback and asset caching are handled by the Worker's `assets` binding — see `wrangler.jsonc` — plus edge security headers via `client/public/_headers`). There is no separate Pages project.
* **Backend API**: a Cloudflare Worker (`server/`, TypeScript + [Hono](https://hono.dev)), bundled by esbuild to `dist/worker.js`. The **same** Worker serves the SPA and the API — `run_worker_first` in `wrangler.jsonc` routes `/api/*` and `/health` to the Worker before the asset layer; everything else is served from assets. Every read and write goes through it: it verifies the Supabase JWT, decides what the caller may do (`server/src/authz/`), then calls Postgres with the service key.
* **Database & Auth**: PostgreSQL on Supabase with PostgREST, Supabase Auth + Storage. Only the Worker reaches the database (with the service key); browser roles have no access to schema `public`, and RLS stays on with no policies as a backstop.

> [!IMPORTANT]
> **Fairness and access control are enforced in the Worker, never in React.**
> Role gating and name-blindness during Round 1 are rules in `server/src/authz/`, applied to every request before the Worker touches the database. Never trust client-side filters for security.

---

## 2. Local Development & Testing

### Prerequisites
* Node.js 22.19+
* Docker (for local PostgreSQL testing) or a local PostgreSQL 17+ installation

### Starting the Local Development Server
```bash
npm install
npm run dev:api    # the Worker, on http://localhost:8787
npm run dev        # in a second terminal: Vite, on http://localhost:5173
```

The Worker needs its secrets first: see [Local Worker Development](#local-worker-development).

### Running Automated Test Suites
```bash
# 1. Typecheck and build verification (the build only typechecks the client)
npm run build
npx tsc --noEmit -p server/tsconfig.json

# 2. Client and Worker suites
npm test

# 3. SQL security assertions, against a throwaway test database
DATABASE_URL="postgresql://postgres:password@localhost:5432/tbg_ats_test" npm run db:test
```

> [!NOTE]
> The SQL suites seed their own accounts, cycles, and applications — they need no
> external seed data. Against a real Supabase test project they run as-is. Against
> a **bare** PostgreSQL (no Supabase), first stand up the platform objects the
> schema assumes — the `auth`/`storage` schemas, PostgREST roles, and base grants:
> ```bash
> psql "$DATABASE_URL" -f db/tests/ci/00_auth_shim.sql   # before schema.sql
> psql "$DATABASE_URL" -f db/tests/ci/01_grants.sql      # before schema.sql too
> npm run db:schema
> ```
> The grants file sets up the default privileges a Supabase project starts with,
> so it must run *before* the schema: run after it, it grants nothing to the
> tables and functions that already exist.
> This mirrors exactly what `.github/workflows/ci.yml` does.

---

## 3. Schema Governance & Migration Workflow

To prevent breaking changes, data loss, and access leaks, follow this strict migration discipline:

### The Golden Rules of Database Changes
1. **Never edit tables or policies directly in the Supabase Dashboard in production.**
2. **Every schema change must be dual-committed**:
   * Create an incremental migration: `db/migrations/YYYYMMDDHHMMSS_descriptive_name.sql` (UTC). Merging to `main` applies it to production
   * Update the master consolidated schema: `db/schema.sql`
3. **Every new table must have RLS enabled — with no policies**:
   ```sql
   alter table public.new_table enable row level security;
   ```
   The Worker reads and writes with the service key, which bypasses RLS. RLS with no policies lets nothing through to anyone else, which is the backstop if a grant is ever made by mistake.
4. **Never grant browser roles anything.** `anon` and `authenticated` have no privileges in schema `public` and no `USAGE` on it; default privileges keep new tables, sequences and functions closed to them. Who may do what is decided in the Worker (`server/src/authz/policies.ts`) and tested there. `db/tests/test_table_grants.sql` and `test_function_grants.sql` fail if a migration hands a browser role access.

---

## 4. Seasonal Cycle Setup & Staff Onboarding

Recruitment runs in cycles (Fall, Winter, Spring). Follow these steps prior to a new recruitment season:

### Step 1: Promote New Staff
Everyone who signs up starts as an applicant. Ask new members and admins to create an
account, then find them on the **Team** screen and give each one a staff role.

### Step 2: Create a New Recruitment Cycle
1. Open **Cycles** and create a cycle: season, year, and when applications open and close.
   Its questions are copied from the most recent cycle.
2. Check the form on **Application Form** before applications open.
3. Choose **Make live**. Only one cycle is live at a time, and it moves the whole club.

---

## 5. Offseason & Inactivity Management

### Free-Tier Inactivity Mitigation
Supabase free-tier databases auto-pause after **7 days of zero API calls**. During the 3–5 month gap between recruitment seasons:
* The repository includes an automated keepalive heartbeat (`.github/workflows/supabase-keepalive.yml`) that pings the database every 3 days.
* GitHub turns off scheduled workflows in a public repository after 60 days without activity. In a long offseason, check that it still runs, and re-enable it from the Actions tab.
* Ensure the repository secret `DATABASE_URL` (the Session pooler URI) is configured under **GitHub Settings $\rightarrow$ Secrets and variables $\rightarrow$ Actions**.

### Upgrading for Live Cycles
During active recruitment cycles (2–4 weeks), it is strongly recommended to upgrade the Supabase project to the **Pro Tier ($25/mo)** to enable:
* Zero auto-pausing.
* Daily backups. **Point-in-Time Recovery**, which can roll back to any second, is a paid add-on on top of Pro.

---

## 5a. Scalability / Load Testing

The hot read paths (deliberation RPC, Bradley-Terry ranking, scoreboard)
all execute in Postgres, so scalability is tested at the database layer. A seed builds a
large synthetic cycle and a suite times each path with `EXPLAIN (ANALYZE)`, asserting
point-lookups stay index-backed and nothing blows past a generous ceiling.

* **In CI:** the **Scalability Load Test** workflow (`.github/workflows/load-test.yml`)
  runs on demand (Actions → Run workflow → pick `small` / `large` / `xl`), and at the
  `large` tier on PRs that change `db/schema.sql` or the load suite. It is not a required check.
* **Locally** (against a throwaway database with the shim + schema + grants applied):
  ```bash
  TIER=large DATABASE_URL="postgresql://postgres:password@localhost:5432/tbg_ats_perf" npm run db:load
  ```
  Tiers: `small` ≈ 300 applicants / 25 reviewers, `large` ≈ 1k / 60, `xl` ≈ 4k / 150.

## 6. High-Concurrency & Deliberation Performance

During final deliberation meetings (when 30+ members score and review candidates in real time):
* **Connections**: The Worker reaches Postgres over HTTP through Supabase's PostgREST, so the app holds no database connections of its own to pool.
* **Aggregated Deliberation RPC**: When reading candidates on the Deliberation screen, the system uses `get_stage_deliberation_data` to compute candidate scores and stats in a single database roundtrip.

---

## 7. Data Archival & Backups

Before launching a new recruitment cycle, create a backup of previous candidate data:

```bash
# Export full database schema and data
pg_dump "$DATABASE_URL" --clean --if-exists -F c -f tbg_ats_backup_$(date +%Y%m%d).dump

# Export candidate roster for cycle archives
psql "$DATABASE_URL" -c "\copy (select * from applications where cycle_id = 'CYCLE_UUID') to 'cycle_archive.csv' csv header"
```

### Privacy Policy

`/privacy` (`client/src/pages/Privacy.tsx`) tells applicants what the portal collects, who sees it and which
companies handle it. Update it, and its date, in the same PR as any change to those. Cloudflare Web Analytics
and its bot check are switched on in the Cloudflare dashboard, so check the policy when changing them there too.

---

## 8. Incident Response & Security Triage

If an authorization issue or potential PII leak is reported:
1. **Check the Worker's rule first**: authorization lives in `server/src/authz/policies.ts` and the `data/` module the route calls; `npm run test:worker` covers them.
2. **Check that browser roles still reach nothing**:
   ```sql
   select has_schema_privilege('authenticated', 'public', 'USAGE') as auth_usage,
          (select count(*) from pg_policies where schemaname = 'public') as policies,
          (select count(*) from pg_tables where schemaname = 'public' and not rowsecurity) as rls_off;
   ```
   All three should be `false`/`0`. The grants suites (`db/tests/test_table_grants.sql`, `test_function_grants.sql`) check the same in full.
3. **Rollback**: `npx wrangler rollback` puts the previous Worker back at once. Migrations have no undo: write a new one that reverses the change, and check first that the older Worker still works with the current database. Restore a Supabase backup only for lost data, since it also loses everything written since.

---

## 9. Cloudflare Worker & Supabase Production Deployment Guide

The frontend and API ship as **one Cloudflare Worker**. `npm run build` bundles the
Worker (`server/src/index.ts` → `dist/worker.js`) and the client (`client/dist`);
`wrangler deploy` uploads both — the Worker plus the static assets it serves.

### Deploying the Worker (CI)

CI/CD lives in `.github/workflows/deploy-cloudflare.yml` (on push to `main`, one run at a
time; a merge during a deploy waits for it):
1. Applies pending migrations to the live database.
2. Builds the client with the `VITE_*` secrets baked in at build time.
3. Runs the repo's own `npx wrangler deploy`, which reads
   `wrangler.jsonc` (Worker name, `main: dist/worker.js`, the `assets` binding, and
   `run_worker_first` for `/api/*`, `/health`).
4. Waits for `/health` to report the commit it just deployed, then checks that the page's scripts and styles load and that a missing file is a 404 (`npm run smoke`).

Required GitHub Actions secrets (**Settings → Secrets and variables → Actions**):

| Secret | Purpose |
|---|---|
| `VITE_SUPABASE_URL` | Supabase project URL, baked into the client bundle |
| `VITE_SUPABASE_ANON_KEY` | Public Supabase anon key, baked into the client bundle |
| `DATABASE_URL` | Supabase **Session pooler** URI, for migrations and the keepalive |
| `CLOUDFLARE_API_TOKEN` | Token with Workers Scripts edit permission |
| `CLOUDFLARE_ACCOUNT_ID` | Target Cloudflare account |

`VITE_API_URL` is deliberately not set: the Worker serves the API on the site's own address.

### Worker Runtime Secrets (server-side)

The public values are under `vars` in `wrangler.jsonc`. Set the secrets with
`npx wrangler secret put <NAME>`, never in `wrangler.jsonc`: the repository is public.
See `server/.env.example`:

| Variable | Purpose |
|---|---|
| `SUPABASE_URL` | Supabase project URL (`wrangler.jsonc`) |
| `SUPABASE_ANON_KEY` | Public anon key (`wrangler.jsonc`) |
| `SUPABASE_SERVICE_ROLE_KEY` | **Secret.** Used for every database and storage call; it bypasses RLS. `/health` reports the Worker unready without it |
| `RESEND_API_KEY` | **Secret.** Sends decision emails; without it, sending is refused |
| `SUPABASE_JWT_SECRET` | **Secret, usually not needed.** Only for a project that still signs tokens with the shared HS256 secret. Production's are ES256, checked against the project's published keys |
| `ALLOWED_ORIGINS` | (`wrangler.jsonc`) Comma-separated browser origins allowed by CORS (production frontend origin). `localhost:5173` / `127.0.0.1:5173` are always allowed for dev |

> [!NOTE]
> CORS is enforced in `server/src/index.ts` — allowlisted origins are reflected,
> never a blanket `*`. Same-origin requests (the SPA served by this same Worker)
> are unaffected.

### Rate Limits

Each signed-in account gets 1,000 requests a minute, and 20 a minute for uploads
and sending decision emails together. Past that the Worker answers 429 for up to a
minute. The numbers are under `ratelimits` in `wrangler.jsonc`: change them there
and deploy. Refusals are in the Worker's logs as `rate limit: refused`, with the
account's id.

### Local Worker Development

`npm run dev` runs only the Vite client (port 5173) and passes `/api` calls to port 8787,
where `npm run dev:api` runs the Worker. Copy `server/.env.example` to `.dev.vars` in the
**repository root**, beside `wrangler.jsonc`, and fill in the secrets; Wrangler does not
look in `server/`. Leave `VITE_API_URL` empty in `client/.env.local`.

> [!WARNING]
> `wrangler.jsonc` points at the production project, so without a different `SUPABASE_URL`
> and keys in `.dev.vars`, the local Worker reads and writes production. To work on a copy, see
> [Testing a branch against a copy of prod](../db/README.md#testing-a-branch-against-a-copy-of-prod).

### Supabase URL & Auth Configuration

After your production Worker domain (e.g. `https://<worker>.workers.dev` or a custom
domain like `https://ats.thebruingroup.org`) is live:
1. Navigate to **Supabase Dashboard** $\rightarrow$ **Authentication** $\rightarrow$ **URL Configuration**.
2. Set **Site URL** to your primary production domain.
3. Add redirect URLs under **Redirect URLs**:
   - `https://ats.thebruingroup.org/**`
   - `https://<worker>.workers.dev/**`
   - `http://localhost:5173/**` (for local development)

