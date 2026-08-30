# TBG ATS — Server (FastAPI)

The application backend. Being introduced incrementally as the **sole database
client**: writes move off the browser's direct-to-Postgres path and behind a
typed, authorized API here. Reads still go direct-to-Postgres from the client for
now.

**Slice 1** ships one endpoint — `POST /api/applications` — which does the whole
application submission as a single atomic transaction (the write that used to be
four-to-five separate, non-transactional supabase-js calls).

## Architecture

```
client (browser) --Supabase Auth--> Supabase (login, session JWT)
client (browser) --Bearer JWT-----> server (this) --asyncpg--> Postgres
```

- Auth stays with Supabase; this service only **verifies** the JWT (`app/auth.py`).
- The DB connection uses Supabase's **transaction pooler (6543)**;
  `statement_cache_size=0` keeps it pooler-safe (`app/db.py`).

### RLS impersonation (defense-in-depth)

The service does **not** connect as an owner/service_role that bypasses RLS. It
connects as a dedicated **`app_backend`** login role that is **NOT** the table
owner, is **NOBYPASSRLS**, and is **NOINHERIT** — so it holds no privileges of its
own (see `db/migrations/034_backend_auth_context.sql`).

At the start of every write transaction, before any table write, the service:

1. `set_config('request.jwt.claims', <verified claims JSON>, true)` (and the flat
   `request.jwt.claim.sub`), and
2. `SET LOCAL ROLE authenticated`.

Both are **transaction-local** (reset on commit/rollback, so they are safe with the
6543 pooler). This is the same pattern PostgREST uses. The consequence: **RLS
policies and the stage/status triggers enforce on backend writes exactly as they
did for the browser's authenticated user.** A leak of the `app_backend` credential
grants nothing beyond what an authenticated end-user can already do.

The stage/status triggers were also made **fail-closed**: a null principal is
treated as most-restrictive (non-admin), so the invariant holds unconditionally.

The app-layer `sub == applicant_id` 403 in the router is a friendly early guard in
front of RLS — not the only line of defense; RLS denies a mismatch regardless.

## Layout

```
app/
  main.py                        FastAPI app, CORS, lifespan pool, /health
  settings.py                    env config (DATABASE_URL, SUPABASE_JWT_SECRET, CORS_ORIGIN)
  db.py                          asyncpg pool factory (transaction pooler)
  auth.py                        current_user dependency — Supabase JWT verify (HS256, pinned)
  deps.py                        get_pool dependency
  schemas.py                     Pydantic models (mirror the client payload + enum sets)
  routers/applications.py        POST /api/applications (authz: sub == applicant_id)
  services/create_application.py the atomic 5-table transaction + read-back
tests/
  test_auth_and_authz.py         401 / 403 units (no DB)
  test_create_application_integration.py  happy path + rollback regression (needs DB)
```

## Local development

```bash
cd server
python3.12 -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"
cp .env.example .env            # fill in DATABASE_URL and SUPABASE_JWT_SECRET

uvicorn app.main:app --reload --port 8000
# OpenAPI schema: http://localhost:8000/openapi.json
# Health:         http://localhost:8000/health
```

The client generates its typed API client from the OpenAPI schema:

```bash
# with the server running:
cd ../client && npm run gen:api      # -> client/src/api/generated/schema.ts
```

## Tests

```bash
cd server
pip install -e ".[dev]"

# Unit tests only (hermetic — no database):
python -m pytest -m "not integration"

# Everything, including integration tests. Point at a DISPOSABLE database that has
# db/schema.sql loaded (+ CI auth shim/grants, or real Supabase) plus at least one
# OPEN cycle, one applicant user, and one question. Connect as a SUPERUSER (e.g.
# postgres): the endpoints impersonate `authenticated` internally so RLS is
# exercised, while the tests' own setup/teardown write directly and must bypass RLS.
# Integration tests skip automatically if the DB is unreachable.
DATABASE_URL=postgresql://postgres:...@host:5432/db SUPABASE_JWT_SECRET=test-secret python -m pytest
```

`test_rollback_leaves_no_application` is the regression guard for the bug this
slice fixes: a mid-write failure must leave **zero** rows.

## Deployment

Containerized via `Dockerfile` (gunicorn + uvicorn workers). Deploy to any
container host (Railway / Render / Fly). Set `DATABASE_URL`, `SUPABASE_JWT_SECRET`,
and `CORS_ORIGIN` (the Cloudflare Pages origin). Moving the database to private
networking and trimming RLS are a later (cutover) slice — not Slice 1.
