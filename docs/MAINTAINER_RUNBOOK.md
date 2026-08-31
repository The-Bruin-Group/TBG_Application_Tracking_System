# Maintainer & Tech Lead Runbook: The Bruin Group ATS

This runbook serves as the operational guide for incoming Tech Directors, Tech Leads, and software engineers maintaining The Bruin Group Applicant Tracking System (ATS).

---

## 1. System Architecture & Core Philosophy

The Bruin Group ATS operates on a modern **three-tier architecture**:
* **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4 deployed on **Cloudflare Pages** (with edge SPA routing via `_redirects` and edge security/caching headers via `_headers`).
* **Backend API**: FastAPI service (`server/`) deployed in a container (acting as the sole transactional database writer).
* **Database & Auth**: PostgreSQL on Supabase with PostgREST, Row-Level Security (RLS) defense-in-depth, and Supabase Auth + Storage.

> [!IMPORTANT]
> **Fairness and access control are enforced in PostgreSQL and the backend API, never in React.**
> Role gating, demographic isolation, and name-blindness during Round 1 are enforced by database policies and security-barrier views. Never trust client-side filters for security.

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

# 2. Frontend unit/integration & adversarial penetration suites (150+ tests)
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
> npm run db:schema
> psql "$DATABASE_URL" -f db/tests/ci/01_grants.sql      # after schema.sql
> ```
> This mirrors exactly what `.github/workflows/ci.yml` does.

---

## 3. Schema Governance & Migration Workflow

To prevent breaking changes, data loss, and RLS leaks, follow this strict migration discipline:

### The Golden Rules of Database Changes
1. **Never edit tables or policies directly in the Supabase Dashboard in production.**
2. **Every schema change must be dual-committed**:
   * Create an incremental migration: `db/migrations/XXX_descriptive_name.sql`
   * Update the master consolidated schema: `db/schema.sql`
3. **Every new table must have RLS enabled**:
   ```sql
   alter table public.new_table enable row level security;
   ```
4. **Define explicit policies for all three roles**:
   * `applicant`: Restricted strictly to their own rows (`applicant_id = auth.uid()`).
   * `member`: Restricted to assigned review queues and name-masked views.
   * `admin`: Full administrative access.

---

## 4. Seasonal Cycle Setup & Staff Onboarding

Recruitment runs in cycles (Fall, Winter, Spring). Follow these steps prior to a new recruitment season:

### Step 1: Pre-Populate the Staff Allowlist
Add all active club members and admins to `staff_allowlist` **before** they register accounts:

```sql
-- Connect via psql or Supabase SQL Editor
insert into staff_allowlist (email, role, full_name)
values 
  ('president@bruingroup.org', 'admin', 'Club President'),
  ('techdirector@bruingroup.org', 'admin', 'Tech Director'),
  ('member@bruingroup.org', 'member', 'Active Member');
```
*When staff members create an account with these email addresses, the `handle_new_user` trigger automatically assigns their staff role. Unlisted emails default to `applicant`.*

### Step 2: Create a New Recruitment Cycle
1. Navigate to **Admin $\rightarrow$ Cycles**.
2. Click **Create New Cycle** (specify Season, Year, Target Class Size, and Timeline).
3. Set the cycle as **Active** (only one cycle can be active at a time).

---

## 5. Offseason & Inactivity Management

### Free-Tier Inactivity Mitigation
Supabase free-tier databases auto-pause after **7 days of zero API calls**. During the 3–5 month gap between recruitment seasons:
* The repository includes an automated keepalive heartbeat (`.github/workflows/supabase-keepalive.yml`) that pings the database every 3 days.
* Ensure repository secrets `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are configured under **GitHub Settings $\rightarrow$ Secrets and variables $\rightarrow$ Actions**.

### Upgrading for Live Cycles
During active recruitment cycles (2–4 weeks), it is strongly recommended to upgrade the Supabase project to the **Pro Tier ($25/mo)** to enable:
* Zero auto-pausing.
* **Point-in-Time Recovery (PITR)**: Allows rolling back accidental roster overwrites or bulk deletions to any specific second.
* Higher database connection limits during live deliberation meetings.

---

## 5a. Scalability / Load Testing

The hot read paths (deliberation RPC, Bradley-Terry ranking, scoreboard, demographics)
all execute in Postgres, so scalability is tested at the database layer. A seed builds a
large synthetic cycle and a suite times each path with `EXPLAIN (ANALYZE)`, asserting
point-lookups stay index-backed and nothing blows past a generous ceiling.

* **In CI:** the **Scalability Load Test** workflow (`.github/workflows/load-test.yml`)
  runs on demand (Actions → Run workflow → pick `small` / `large` / `xl`) and nightly at
  the `large` tier. It is intentionally off the per-PR gate — seeding is slow.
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
1. **Verify RLS policies**:
   ```sql
   select tablename, rowsecurity from pg_tables where schemaname = 'public';
   ```
2. **Test as Member/Applicant**: Run `db/tests/test_rls_security.sql` to identify any failing security assertions.
3. **Rollback**: If a bad migration was deployed, re-apply the previous migration state or restore from the latest Supabase backup.

---

## 9. Cloudflare Pages & Supabase Production Deployment Guide

### Setting Up Cloudflare Pages (Frontend)

1. **Create Cloudflare Pages Project**:
   - In Cloudflare Dashboard, go to **Workers & Pages** $\rightarrow$ **Create Application** $\rightarrow$ **Pages** $\rightarrow$ **Connect to Git**.
   - Select the `The_Bruin_Group_ATS` repository.
2. **Build Settings**:
   - **Framework preset**: `None` (or `Vite`)
   - **Build command**: `npm run build --workspace=client`
   - **Build output directory**: `client/dist`
   - **Root directory**: `/`
3. **Environment Variables** (Settings $\rightarrow$ Environment variables):
   | Variable | Value | Description |
   |---|---|---|
   | `VITE_SUPABASE_URL` | `https://<project-ref>.supabase.co` | Supabase project URL |
   | `VITE_SUPABASE_ANON_KEY` | `<anon-jwt>` | Public Supabase client key |
   | `VITE_API_URL` | `https://api.ats.thebruingroup.org` | Public URL of the FastAPI backend |
   | `NODE_VERSION` | `22` | Node.js runtime version |
4. **SPA Routing & Security Headers**:
   - `client/public/_redirects` provides SPA client-side fallback (`/* /index.html 200`).
   - `client/public/_headers` enforces edge security headers and immutable asset caching.
5. **Web Analytics**:
   - In Pages $\rightarrow$ Settings $\rightarrow$ Web Analytics, toggle ON Cloudflare Web Analytics for zero-overhead, cookie-free telemetry.

### Supabase URL & Auth Configuration

After your Cloudflare Pages domain (e.g. `https://the-bruin-group-ats.pages.dev` or custom domain `https://ats.thebruingroup.org`) is live:
1. Navigate to **Supabase Dashboard** $\rightarrow$ **Authentication** $\rightarrow$ **URL Configuration**.
2. Set **Site URL** to your primary production domain (e.g., `https://ats.thebruingroup.org` or `https://the-bruin-group-ats.pages.dev`).
3. Add redirect URLs under **Redirect URLs**:
   - `https://ats.thebruingroup.org/**`
   - `https://the-bruin-group-ats.pages.dev/**`
   - `https://*.the-bruin-group-ats.pages.dev/**` (for preview deployments)
   - `http://localhost:5173/**` (for local development)

### Backend API CORS Configuration

The FastAPI backend (`server/`) allows Cloudflare Pages origins:
- `CORS_ORIGIN`: Set to your custom production domain (e.g., `https://ats.thebruingroup.org,https://the-bruin-group-ats.pages.dev`).
- Preview branches ending in `.pages.dev` are automatically matched via regex in `server/app/settings.py`.

