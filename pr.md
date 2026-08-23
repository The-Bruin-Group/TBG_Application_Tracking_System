## Summary

Enhances the recruitment review and deliberation user experience with React 19 native PDF rendering via `pdfjs-dist`, celebration transition overlays with UCLA Gold & Blue particle physics, granular 5-cohort academic grade filtering across Rankings and Deliberation, streamlined candidate cards, dedicated navigation icons, and aligned layout headers.

## Related issue

Closes #

## Changes

**PDF Viewer & Canvas Rendering** (`frontend/src/components/PdfViewer.tsx`, `frontend/src/pages/ApplicationCompare.tsx`)
- Replaced the React 18 dispatcher wrapper dependencies with native React 19 HTML5 `<canvas>` rendering using `pdfjs-dist`.
- Added dynamic DPR (device pixel ratio) scaling for crisp Retina displays, automatic width fitting, and in-flight render task cancellation on rapid candidate pair switching.
- Updated PDF viewer container to natural height expansion, eliminating awkward nested vertical scrollbars so resumes display in full height seamlessly.

**Celebratory Submission Overlay & Confetti Physics** (`frontend/src/components/ConfettiCanvas.tsx`, `frontend/src/pages/ApplicationCompare.tsx`)
- Created a zero-dependency 60fps HTML5 Canvas confetti engine strictly using UCLA Gold (`#FFD100`, `#FFB81C`, `#FFE87C`, `#F59E0B`) and UCLA Blue (`#2774AE`, `#005587`, `#3B82F6`, `#1E3A8A`).
- Added a 1.4-second smooth celebration transition overlay on vote submission ("Choice Recorded! Prepping next candidate pair…") that masks network write latency and next-pair PDF preloading.
- Added milestone completion card celebrating reviewer queue completion with direct navigation to rankings.

**Comparison UI & Queue Drawer** (`frontend/src/pages/ApplicationCompare.tsx`)
- Simplified side-by-side candidate titles to clean `Candidate 1` and `Candidate 2` labels for blind review.
- Converted drawer filter pill rows to a clean 2-column dropdown grid (`Grade Cohort` and `Review Status`).
- Removed duplicate queue drawer buttons from the top bar, preserving a single topbar progress counter and the main header action button.

**5-Cohort Academic Grade Filtering** (`frontend/src/types/index.ts`, `frontend/src/pages/ApplicationRankings.tsx`, `frontend/src/pages/Deliberation.tsx`)
- Maintained database schema integrity with `ApplicantPool` (`freshman` | `sophomore_plus`) while introducing granular `GradeCohort` filtering across all 5 classes: **Freshman**, **Sophomore**, **Junior**, **Junior Transfer**, and **Senior**.
- Added 5-cohort dropdown selectors to **Applicant Rankings** and **Deliberation Mode**, dynamically deriving cohorts from standing and graduation year via `deriveGradeCohort`.
- Integrated cohort filtering into Deliberation's `⚡ Advance Top N` batch advancement tool.

**Deliberation Screen Decluttering** (`frontend/src/pages/Deliberation.tsx`)
- Removed the circular rank number badges and redundant quick-action advance/reject buttons from the left sidebar roster cards.
- Preserved clean status badges (`✓ Advancing`, `✕ Not Selected`, `Undecided`) in the roster while keeping formal decision controls in the main detail dossier pane.

**Navigation Icons & Layout Alignment** (`frontend/src/components/icons.tsx`, `frontend/src/components/AppLayout.tsx`)
- Designed and exported dedicated SVG icons:
  - `CompareIcon`: Dual side-by-side comparison cards for **Application Review**.
  - `RankingsIcon`: 1st/2nd/3rd step leaderboard podium for **Applicant Rankings**.
  - `DeliberationIcon`: Scales of Justice / Balance for **Deliberation Mode**.
- Locked both the Sidebar Logo Header and the TopBar `<header>` to an identical height (`h-16` / 64px), creating a seamless horizontal border line that aligns at a clean $90^\circ$ cross-hair with the vertical sidebar border.

## Testing

- [x] Ran the app locally and verified all modified screens (`/compare`, `/rankings`, `/deliberation`, `/home`)
- [x] `npm run build` passes cleanly (0 TypeScript/Vite errors)
- [x] `npm test` passes (all 78 unit & adversarial suites passing)

| Check | Result |
| --- | --- |
| React 19 `pdfjs-dist` Canvas Rendering | Crisp rendering on Retina screens, no hook dispatcher runtime errors |
| Candidate Labeling | Labeled as `Candidate 1` and `Candidate 2` in compare view |
| Confetti & Transition Overlay | 60fps particle burst in UCLA Gold & Blue, masks next PDF load latency |
| Queue Drawer Filters | Compact 2-column dropdown grid for grade cohort and review status |
| Rankings & Deliberation Filters | Independent filtering for all 5 cohorts (Freshman, Sophomore, Junior, Junior Transfer, Senior) |
| Deliberation Left Sidebar | Cleaned candidate cards without redundant buttons or number badges |
| Header Border Alignment | Sidebar logo header and topbar header meet at exact `h-16` level line |
| Full Test Suite | **78 passing (0 failures, 0 regressions)** |

## Notes for Reviewers

- **Database Enum Invariant**: The PostgreSQL `applicant_pool` enum remains untouched as `'freshman' | 'sophomore_plus'`, ensuring complete compatibility with backend RLS policies and RPC functions while enabling granular 5-cohort UI filtering through `deriveGradeCohort`.
- **Zero Additional NPM Dependencies**: Both the native PDF Canvas viewer and Confetti particle physics engine are implemented without adding heavy third-party NPM packages, keeping the client bundle lean.
