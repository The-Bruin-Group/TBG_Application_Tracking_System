# Maintainer & Tech Lead Runbook: The Bruin Group ATS

This runbook serves as the operational guide for incoming Tech Directors, Tech Leads, and software engineers maintaining The Bruin Group Applicant Tracking System (ATS).

---

## 1. System Architecture & Core Philosophy

The Bruin Group ATS runs as a **single Cloudflare Worker in front of Supabase**:
* **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4. Built to `client/dist` and served as static assets by the Worker (SPA fallback and asset caching are handled by the Worker's `assets` binding — see `wrangler.jsonc` — plus edge security headers via `client/public/_headers`). There is no separate Pages project.
* **Backend API**: a Cloudflare Worker (`server/`, TypeScript + [Hono](https://hono.dev)), bundled by esbuild to `dist/worker.js`. The **same** Worker serves the SPA and the API — `run_worker_first` in `wrangler.jsonc` routes `/api/*`, `/groups/*`, and `/health` to the Worker before the asset layer; everything else is served from assets. Every read and write goes through it: it verifies the Supabase JWT, decides what the caller may do (`server/src/authz/`), then calls Postgres with the service key.
* **Database & Auth**: PostgreSQL on Supabase with PostgREST, Supabase Auth + Storage. Only the Worker reaches the database (with the service key); browser roles have no access to schema `public`, and RLS stays on with no policies as a backstop.

> [!IMPORTANT]
> **Fairness and access control are enforced in the Worker, never in React.**
> Role gating and name-blindness during Round 1 are rules in `server/src/authz/`, applied to every request before the Worker touches the database. Never trust client-side filters for security.

---

## 2. Local Development & Testing

### Prerequisites
* Node.js v20+
* Docker (for local PostgreSQL testing) or a local PostgreSQL 15+ installation

### Starting the Local Development Server
```bash
npm install
npm run dev        # Vite dev server running at http://localhost:5173
```

### Running Automated Test Suites
```bash
# 1. Typecheck and build verification
npm run build

# 2. Client and Worker suites
npm test

# 3. SQL RLS & Security assertions against a live test database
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
   * Create an incremental migration: `db/migrations/XXX_descriptive_name.sql`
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
1. Navigate to **Admin $\rightarrow$ Cycles**.
2. Click **Create New Cycle** (specify Season, Year, Target Class Size, and Timeline).
3. Set the cycle as **Active** (only one cycle can be active at a time).

---

## 5. Offseason & Inactivity Management

### Free-Tier Inactivity Mitigation
Supabase free-tier databases auto-pause after **7 days of zero API calls**. During the 3–5 month gap between recruitment seasons:
* The repository includes an automated keepalive heartbeat (`.github/workflows/supabase-keepalive.yml`) that pings the database every 3 days.
* Ensure the repository secret `DATABASE_URL` (the Session pooler URI) is configured under **GitHub Settings $\rightarrow$ Secrets and variables $\rightarrow$ Actions**.

### Upgrading for Live Cycles
During active recruitment cycles (2–4 weeks), it is strongly recommended to upgrade the Supabase project to the **Pro Tier ($25/mo)** to enable:
* Zero auto-pausing.
* **Point-in-Time Recovery (PITR)**: Allows rolling back accidental roster overwrites or bulk deletions to any specific second.
* Higher database connection limits during live deliberation meetings.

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
* **Connection Pooling**: Always ensure client connections use the transaction pooler on port `6543` / `54329` (Supavisor) rather than direct session connections.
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
4. Waits for `/health` to report the commit it just deployed (`npm run smoke`).

Required GitHub Actions secrets (**Settings → Secrets and variables → Actions**):

| Secret | Purpose |
|---|---|
| `VITE_SUPABASE_URL` | Supabase project URL, baked into the client bundle |
| `VITE_SUPABASE_ANON_KEY` | Public Supabase anon key, baked into the client bundle |
| `VITE_API_URL` | Base URL the client uses for API calls. Leave **empty** so calls are same-origin (the Worker serves the API); set only if the API is split onto a different host |
| `CLOUDFLARE_API_TOKEN` | Token with Workers Scripts edit permission |
| `CLOUDFLARE_ACCOUNT_ID` | Target Cloudflare account |

### Worker Runtime Secrets (server-side)

The Worker's own config is **never** in the client bundle — set it as Wrangler
secrets/vars (`wrangler secret put <NAME>`, or the dashboard under the Worker's
**Settings → Variables**). See `server/.env.example`:

| Variable | Purpose |
|---|---|
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_ANON_KEY` | Public anon key (the Worker forwards the caller's JWT on top) |
| `SUPABASE_JWT_SECRET` | HS256 secret used to **verify** the bearer token on every request; auth fails closed if unset |
| `ALLOWED_ORIGINS` | Comma-separated browser origins allowed by CORS (production frontend origin). `localhost:5173` / `127.0.0.1:5173` are always allowed for dev |

> [!NOTE]
> CORS is enforced in `server/src/index.ts` — allowlisted origins are reflected,
> never a blanket `*`. Same-origin requests (the SPA served by this same Worker)
> send no `Origin` header and are unaffected. If the project uses asymmetric JWT
> signing keys (RS256/ES256) instead of the shared secret, adjust the verification
> in `server/src/middleware/auth.ts` to the JWKS flow before deploying.

### Rate Limits

Each signed-in account gets 1,000 requests a minute, and 20 a minute for uploads
and sending decision emails together. Past that the Worker answers 429 for up to a
minute. The numbers are under `ratelimits` in `wrangler.jsonc`: change them there
and deploy. Refusals are in the Worker's logs as `rate limit: refused`, with the
account's id.

### Local Worker Development

`npm run dev` runs only the Vite client (port 5173). To exercise the API locally,
run the Worker with `wrangler dev` and copy `server/.env.example` to
`server/.dev.vars` for its secrets. Point the client at it by setting `VITE_API_URL`
in `client/.env.local` to the local Worker address.

### Supabase URL & Auth Configuration

After your production Worker domain (e.g. `https://<worker>.workers.dev` or a custom
domain like `https://ats.thebruingroup.org`) is live:
1. Navigate to **Supabase Dashboard** $\rightarrow$ **Authentication** $\rightarrow$ **URL Configuration**.
2. Set **Site URL** to your primary production domain.
3. Add redirect URLs under **Redirect URLs**:
   - `https://ats.thebruingroup.org/**`
   - `https://<worker>.workers.dev/**`
   - `http://localhost:5173/**` (for local development)

