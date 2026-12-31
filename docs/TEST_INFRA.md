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
| QA handoff | `qa/*.test.ts` | `npm run test:qa` | What `npm run qa` asks for, and what it accepts back. |
| Load | `db/tests/load/*` | `load-test.yml` (manual, or on PRs that change the schema or the load suite) | Times the hot read paths on a seeded cohort. |

`npm test` runs the client, Worker and QA handoff suites. Typecheck separately: `npm run build`
for the client, `npx tsc --noEmit -p server/tsconfig.json` for the Worker
(tsx strips types without checking them). CI runs both.

## The test season

`qa/` builds a whole recruiting season on a local Supabase of its own (ports 5532x,
app on 5174), beside the normal local one. It needs Docker and never touches a real
project: every script refuses an address that isn't local.

| Command | What it does |
|---|---|
| `npm run qa:setup` | Start Supabase, load `db/schema.sql`, and have all 40 applicants apply |
| `npm run qa:start` | Run the app on it at http://localhost:5174 |
| `npm run qa:reset` | Back to the starting data. `-- --undecided` leaves out the decided examples |
| `npm run test:browser` | The browser tests below. They reset the season as they go |
| `npm run qa -- 270` | Get a pull request ready to test by hand, below |
| `qa/state.sh` | Move the round, the application window, a session or an interview |

Accounts and their password are written to `qa/accounts.json`, which is not committed.
The applicants are listed in `qa/season/applicants.json`, and apply through the Worker
itself. After changing that list run `qa/season/build.sh`, which writes their resumes
with the generator in `synthetic/`. A new kind of question needs an answer in
`qa/seed.ts`, or the type check fails.

### Browser tests

`npm run test:browser` runs these on the test season.

**The hard rules** (`applicants.spec.ts`, `members.spec.ts`): until the Decision round nobody can tell that theirs
has been made, and members never learn decisions, withdrawals, phone numbers or how
others graded. Each test captures everything one person can see, which is the answer to
every GET route plus the HTML of their screens, then makes a decision and expects no
difference. New routes are included by themselves. One that takes a new kind of id fails
until `qa/browser/see.ts` knows what to put there.

**A whole season** (`season.spec.ts`): someone applies, and goes through the resume round,
coffee chats, showcase and interviews to a decision. Each step is clicked through once and
asked of the Worker directly for everyone else. The five tests carry on from each other, so
the first failure skips the rest. Draws and pairings are random: test the rules they keep,
never who ended up where.

**Two people at once** (`together.spec.ts`): two browsers side by side, where the second
acts on a page that was right when it loaded. They must not undo the first without knowing,
and must be told what happened. Races are also sent straight to the Worker, several at a
time. `test.fail()` marks a known gap: it passes while the gap is there, and fails once it is
fixed, which is when to take the line out.

On GitHub they run on two machines, and only when a pull request changes something that
could matter. `.github/scripts/browser-tests-needed.sh` lists what can't.

They reset the test season as they go, and leave it wherever the last test ended.
`npm run qa:reset` puts it back.

The first run needs `npx playwright install --only-shell chromium`. A failure keeps a
recording in `qa/results/browser`, opened with `npx playwright show-trace`.

### Testing a pull request by hand

`npm run qa -- 270` gets pull request 270 ready for Antigravity, or for a person. It loads the
code as it would be once merged, builds the test season, starts the app, and says what to
paste. `npm run qa -- D` does the same for part D of the full sweep, on `main`. Add `--print` to only
read the instructions. It needs Docker, `gh`, and ports 5174 and 8788 free.

- The code goes in `.claude/worktrees/qa-handoff`, which nobody else should work in.
- `qa/scope.ts` works out which features changed, from `qa/FEATURES.md` and what imports what. A new
  screen needs a line there, or `npm run test:qa` fails.
- The instructions come from `qa/ANTIGRAVITY_BRIEF.md`. After a fix, add a line under "Fixed since"; when
  something is reported that is on purpose, add one under "By design".
- The report is `findings.json`, in the format `qa/findings.ts` sets. `npm run qa:check -- pr-270` says what
  it still lacks, then sums it up. Reports are not committed: this repo is public.

A report is a claim. For each bug, reproduce it, write a test that fails because of it, then fix it:
in `qa/browser` if it takes a browser, or else in the Worker, client or SQL suites, which are faster. The
test stays, so nobody has to look for that bug by hand again.

## SQL suites in CI
`db/tests/run_suites.sh` runs every `db/tests/test_*.sql` in the
"PostgreSQL Schema & RLS Security Suite" job of `.github/workflows/ci.yml`, so a
new suite needs no wiring. Each suite must roll back, and can assume an empty
database. It is Postgres 17, production's version, plus `db/tests/ci/00_auth_shim.sql` and
`01_grants.sql`, applied before `db/schema.sql`.

To run them locally, see `docs/MAINTAINER_RUNBOOK.md`.

## Security boundaries
- `test_rls_security.sql` (`npm run db:test`): acting as each browser role, the
  database refuses every direct read, write and call.
- `test_table_grants.sql`, `test_function_grants.sql`: pin the grants, so only
  the Worker's service role can touch data.
- Worker suites: role checks on every route (admin, member, applicant,
  deactivated).
