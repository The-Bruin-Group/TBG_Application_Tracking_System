# E2E Test Infra: The Bruin Group ATS

## Test Philosophy
- Multi-tier validation: SQL database RLS privilege assertions, API unit & integration tests, TypeScript type checking & bundling, and adversarial security penetration tests.
- Opaque-box security verification: test as `applicant`, `member`, and `admin` roles to ensure zero privilege escalation, zero PII unmasking, zero demographic snooping, and zero score leakage.

## Feature Inventory & Test Coverage
| # | Feature | Source | Tier 1 (Functional) | Tier 2 (Boundary/Edge) | Tier 3 (Cross-Feature) | Tier 4 (Adversarial/Real-World) |
|---|---------|--------|:-------------------:|:----------------------:|:----------------------:|:-------------------------------:|
| 1 | Role Escalation Protection | R1 | ✓ Non-admin cannot set role | ✓ Injection / null role checks | ✓ Self-update vs admin update | ✓ Direct SQL & JWT tampering |
| 2 | Name-Blindness in Resume Round | R1 | ✓ Names masked in Round 1 | ✓ Unmasking in later rounds | ✓ Document resume access | ✓ SQL view penetration & storage checks |
| 3 | Demographic Isolation | R1, R4 | ✓ Admin views demographics | ✓ Member denied demographics | ✓ Applicant denied demographics | ✓ Direct query & aggregation penetration |
| 4 | Review Queue Isolation | M1, M2 | ✓ Member sees assigned only | ✓ Unassigned reviews blocked | ✓ Cross-reviewer grading | ✓ Review score definer view restrictions |
| 5 | Live Admin Dashboard | R2 | ✓ Live stage counts render | ✓ Empty cycle / zero applicants | ✓ Switch cycle & refresh | ✓ Grader coverage & attention accuracy |
| 6 | Live Member Dashboard | R2 | ✓ Pairwise & grading queues | ✓ Transitions between rounds | ✓ Multiple review submissions | ✓ Session user ID filtering |
| 7 | Live Applicant Portal | R3 | ✓ Submit application & questions | ✓ Character limits & required | ✓ Demographics optional save | ✓ Progress status & milestone isolation |
| 8 | Admin Demographics Screen | R4 | ✓ 4-dimension breakdowns | ✓ Funnel retention logic | ✓ Multi-select race/ethnicity | ✓ Role authorization enforcement |
| 9 | Mock Elimination & Build | R5 | ✓ 0 mock imports in src/ | ✓ mock/ folder deleted | ✓ Full bundle generation | ✓ TypeScript compilation `npm run build` |

## Test Architecture
- **SQL Security Suite**: `backend/tests/test_rls_security.sql` — comprehensive role impersonation tests against Postgres RLS policies (`npm run db:test`).
- **Frontend & Logic Suite**: `npm run test:frontend` (node test runner across `frontend/src/__tests__/*.test.ts`).
- **Adversarial Security Suite**: `npm run test:adversarial` (`backend/tests/adversarial/*.mjs`).
- **Unified Test Command**: `npm test` or `npm run test:all`.
- **Build & Integrity**: `npm run build` (tsc -b + vite build).
- **Static Mock Reference Check**: `grep -rn "mock" frontend/src`.

