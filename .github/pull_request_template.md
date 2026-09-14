## Summary

<!-- What does this PR do, and why? One or two sentences. -->

## Related issue

<!-- Link the issue this closes so it auto-closes on merge. -->
Closes #

## Changes

<!-- Bullet the notable changes so a reviewer knows where to look. -->
-

## Database & Schema Governance Checklist

<!-- If this PR introduces or modifies database tables, views, triggers, RPCs, or RLS policies: -->
- [ ] **RLS Enforcement**: Every new table has `ALTER TABLE ... ENABLE ROW LEVEL SECURITY;` — and **no policies**
- [ ] **No Browser Access**: No grants or policies for `anon` / `authenticated`; access rules live in the Worker (`server/src/authz/`) with tests in `server/src/__tests__/`
- [ ] **Name-Blinding Invariant**: Verified no candidate PII (names, emails, phones) is exposed to members during Round 1 (`application` stage)
- [ ] **Demographic Isolation**: Verified demographic data never reaches members (admins, and an applicant's own answers only)
- [ ] **Dual Schema Sync**: Schema changes are reflected in both a numbered migration (`db/migrations/XXX_name.sql`) AND merged into `db/schema.sql`
- [ ] **Tests**: Access rules tested in `server/src/__tests__/`; `db/tests/test_table_grants.sql` and `test_function_grants.sql` still pass

## Testing & Quality Assurance

<!-- Verify all automated gates pass locally before submitting -->
- [ ] `npm run lint` passes
- [ ] `npm run build` (Typecheck & Vite packaging) passes
- [ ] `npm test` (Unit, integration, and adversarial suites) passes
- [ ] `npm run db:test` (PostgreSQL security suite) passes against local database

## Notes for reviewers

<!-- Anything to flag: tradeoffs, follow-ups, areas you're unsure about. Optional. -->
