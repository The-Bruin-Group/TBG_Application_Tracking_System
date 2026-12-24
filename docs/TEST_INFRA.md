# Test Infra: The Bruin Group ATS

## The rule
Every test runs the code the app runs. A test that copies a function into
itself, or that regexes a `.tsx` file for a class name or string, passes
whatever the app does and is not accepted (#127 removed the ones that did).
When logic you want to test lives inline in a page, move it into `client/src/lib`
first and import it from both the page and the test.

## Where tests live

| Layer | Location | Command | Runs |
|---|---|---|---|
| Client logic and components | `client/src/__tests__/*.test.ts` | `npm run test:client` | `node:test` via tsx. Components render with `renderToStaticMarkup`. |
| Worker routes and data | `server/src/__tests__/*.test.ts` | `npm run test:worker` | Each route against a stubbed Supabase, through `support/worker.ts`. Who may do what is tested here. |
| Database | `db/tests/test_*.sql` | `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f <file>` | Plain `DO` blocks that `raise notice '[PASS] …'` and `raise exception` on failure. No pgTAP: CI does not install it. |
| Schema and migrations | `db/tests/ci/check_schema_drift.sh` | CI only | Replays the migrations, so a broken one fails here, and checks the result matches `db/schema.sql`. |
| Load | `db/tests/load/*` | `load-test.yml` (manual, or on PRs that change the schema or the load suite) | Times the hot read paths on a seeded cohort. Being rebuilt under #125. |

`npm test` runs the client and Worker suites. Typecheck separately: `npm run build`
for the client, `npx tsc --noEmit -p server/tsconfig.json` for the Worker
(tsx strips types without checking them). CI runs both.

## SQL suites in CI
`db/tests/run_suites.sh` runs every `db/tests/test_*.sql` in the
"PostgreSQL Schema & RLS Security Suite" job of `.github/workflows/ci.yml`, so a
new suite needs no wiring. Each suite must roll back, and can assume an empty
database. It is Postgres 17, production's version, plus `db/tests/ci/00_auth_shim.sql` and
`01_grants.sql`, applied before `db/schema.sql`.

To run them locally without Docker, see `docs/MAINTAINER_RUNBOOK.md`.

## Security boundaries
- `test_rls_security.sql` (`npm run db:test`): acting as each browser role, the
  database refuses every direct read, write and call.
- `test_table_grants.sql`, `test_function_grants.sql`: pin the grants, so only
  the Worker's service role can touch data.
- Worker suites: role checks on every route (admin, member, applicant,
  deactivated).
