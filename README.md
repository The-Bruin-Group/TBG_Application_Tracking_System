# The Bruin Group — Applicant Tracking System

Recruiting ATS for The Bruin Group. React frontend, FastAPI backend, Postgres on Supabase,
backend hosted on Render.

## Status

Frontend UI only. All data comes from an in-memory mock (`frontend/src/mock/`) — no backend
or database yet.

## Running the frontend

```bash
cd frontend
npm install
npm run dev
```

Then open http://localhost:5173.

There is no login yet. The **View as** dropdown at the bottom of the sidebar switches between
admin and club member. The system is members/admin-only for now — applicants do not sign in,
and application submission is handled elsewhere. `applicant` remains in the data model as the
classification for the people being tracked; it just has no UI in this build.

## Recruitment funnel

`Application → Coffee Chat → Group Showcase → Final Round → Decision`

Defined once in `frontend/src/types/index.ts` (`STAGE_ORDER`, `STAGE_LABELS`); every screen
derives its stage UI from there.

## Screens

Navigation is a left sidebar, split into the day-to-day screens and the ones that change how
the cycle runs.

| Route | Who | What it does |
| --- | --- | --- |
| `/home` | Admin | At-a-glance counts, round timeline, grading coverage, what needs attention |
| `/member` | Member | Round timeline plus their grading queue for the current round |
| `/grade` | Admin + member | One candidate at a time: their material left, rubric and scores right |
| `/scoreboard` | Admin | Per-grader progress and score calibration |
| `/demographics` | Admin | Demographic composition at every round, to surface funnel drop-off |
| `/applicants` | Admin | Full applicant table, detail drawer with advance/accept/reject |
| `/cycles` | Admin | Advance the club to the next round; key dates and per-round counts |
| `/team` | Admin | Who can grade, who can run the cycle |

An applicant's `stage` and the cycle's `current_stage` are different things: the first is
where one person is, the second is what the club as a whole is working on. `/cycles` moves
the second, `/applicants` moves the first.

## Grading

Each reviewer scores four categories 1–5 — the resume plus each written response —
and the overall is their unweighted mean. Scoring separately is deliberate: it shows
whether someone is a strong writer with a thin resume, and it makes reviewer
calibration measurable. A review can be saved as a draft; it only counts as complete
once every category has a score.

**Grading follows the round.** What you grade depends on the cycle's current stage, defined
in `ROUND_CONFIG` (`frontend/src/mock/data.ts`):

- **Resume screen** — the resume and each written response, with the **Resume / Free response**
  toggle in the top bar switching the document and its rubric.
- **Coffee chat** — scored on motivation, communication, and curiosity.
- **Group interview** — collaboration, problem-solving, communication, leadership.
- **Final case interview** — structure, analysis, business sense, communication.
- **Decision** — deliberation, not grading; the screen says so.

The queue is scoped to that round too, so nobody grades last round's stage by accident. On the
live interview rounds there's no transcript to show, so the left pane gives the interviewer the
candidate's background for reference and the scoring is of the conversation itself.

The screen shows one candidate at a time, and the rubric next to the score buttons changes with
the round — the bands are written down in `data.ts` so two graders land in the same
neighborhood. **Submit & next** jumps to the next unscored person. The queue sits behind the
**Queue** button rather than a permanent rail, because reading the document is the actual work
and it should get the width.

A `Review` stores a single `scores` map keyed by category id, so the same type serves every
round; `overallScore` is the unweighted mean and `isComplete` checks the round's categories.

Members grade only what they're assigned. Admins grade the whole pool.

## Demographics and grading are deliberately separated

Demographic data is self-reported, optional, and **stripped from every payload that
reaches a grading surface** (`listGradingQueue` in `frontend/src/mock/api.ts`). Only
the admin demographics screen ever receives it.

The FastAPI side has to enforce this the same way — serve demographics from a
separate admin-only endpoint rather than filtering in the client, since anything
omitted only in the browser is still one devtools tab away.

Two reporting caveats the screen states on its face: race/ethnicity is multi-select
so its totals count selections rather than people, and later rounds hold few enough
people that percentages swing wildly on a single decision.

## Layout

```
frontend/src/
  types/        Domain types + scoring helpers, shared with the future Pydantic models
  mock/         Seed data (25 applicants) + async fake API — the seam the real backend replaces
  context/      SessionContext — stand-in for auth
  components/   Layout, drawer, shared UI primitives
  pages/        One file per screen
```

## Wiring up the real backend

`frontend/src/mock/api.ts` is the only file that knows where data comes from. Every export is
async and returns snake_case JSON matching what FastAPI will serve, so each function body
becomes a `fetch` call and nothing in `pages/` or `components/` changes.

Role gating in `App.tsx` is cosmetic — it hides nav, nothing more. Real authorization has to
be enforced in FastAPI.
