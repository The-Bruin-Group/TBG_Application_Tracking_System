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
- [ ] **RLS Enforcement**: Every new table has `ALTER TABLE ... ENABLE ROW LEVEL SECURITY;`
- [ ] **Role Policies**: Added explicit `SELECT`, `INSERT`, `UPDATE`, `DELETE` policies for all 3 roles (`applicant`, `member`, `admin`)
- [ ] **Name-Blinding Invariant**: Verified no candidate PII (names, emails, phones) is exposed to members during Round 1 (`application` stage)
- [ ] **Demographic Isolation**: Verified demographic data is restricted strictly to the `admin` role
- [ ] **Dual Schema Sync**: Schema changes are reflected in both a numbered migration (`backend/migrations/XXX_name.sql`) AND merged into `backend/schema.sql`
- [ ] **SQL Test Assertions**: Added corresponding test assertions in `backend/tests/test_rls_security.sql`

## Testing & Quality Assurance

<!-- Verify all automated gates pass locally before submitting -->
- [ ] `npm run lint` passes
- [ ] `npm run build` (Typecheck & Vite packaging) passes
- [ ] `npm test` (Unit, integration, and adversarial suites) passes
- [ ] `npm run db:test` (PostgreSQL RLS security suite) passes against local database

## Notes for reviewers

<!-- Anything to flag: tradeoffs, follow-ups, areas you're unsure about. Optional. -->
