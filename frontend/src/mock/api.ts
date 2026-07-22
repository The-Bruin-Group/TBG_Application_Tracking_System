import type {
  Application,
  ApplicationStatus,
  DemographicBreakdown,
  InterviewSlot,
  Review,
  ReviewerProgress,
  Role,
  Stage,
  TimelineEvent,
  User,
} from '../types'
import {
  FIRST_GEN_LABELS,
  GENDER_LABELS,
  RACE_LABELS,
  SCHOOL_LABELS,
  STAGE_ORDER,
  isComplete,
  overallScore,
} from '../types'
import {
  FIRST_GEN_LABEL_ORDER,
  PROMPT_IDS,
  SCHOOL_ORDER,
  applications as seedApplications,
  currentCycle,
  interviewSlots as seedSlots,
  reviews as seedReviews,
  users as seedUsers,
} from './data'

/**
 * In-memory stand-in for the FastAPI backend.
 *
 * Every export here is async and returns plain JSON-shaped data, so replacing a
 * body with `fetch(`${API_URL}/...`)` is a one-line change per function. State
 * lives in module-level arrays: mutations survive navigation but reset on a
 * full page reload, which is what we want while designing screens.
 */

const LATENCY_MS = 250

const db = {
  users: [...seedUsers],
  applications: seedApplications.map((a) => ({ ...a })),
  reviews: seedReviews.map((r) => ({ ...r, response_scores: { ...r.response_scores } })),
  slots: [...seedSlots],
}

function delay<T>(value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), LATENCY_MS))
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

/**
 * Strips demographics before anything reaches a grading surface. Reviewers must
 * never receive this data — the real backend has to do the same on its side,
 * since anything omitted only in the client is still one devtools tab away.
 */
function forReviewer(app: Application): Application {
  const { demographics: _demographics, ...rest } = app
  return rest
}

export async function listUsers(): Promise<User[]> {
  return delay(clone(db.users))
}

export async function getCycle() {
  return delay(clone(currentCycle))
}

/** Admin view: every application in the cycle, demographics included. */
export async function listApplications(): Promise<Application[]> {
  return delay(clone(db.applications))
}

/**
 * The grading queue, with demographics stripped.
 *
 * Members see only what they were assigned; admins can grade anyone, so they get
 * the full pool. Withdrawn applicants are dropped either way — nobody should
 * spend a review slot on someone who left.
 */
export async function listGradingQueue(
  reviewerId: string,
  role: Role,
): Promise<Application[]> {
  const queue = db.applications
    .filter((a) => a.status !== 'withdrawn')
    .filter((a) => role === 'admin' || a.assigned_reviewer_ids.includes(reviewerId))
    .map(forReviewer)
  return delay(clone(queue))
}

export async function getApplication(id: string): Promise<Application | null> {
  return delay(clone(db.applications.find((a) => a.id === id) ?? null))
}

/** Applicant view: the one application belonging to this user. */
export async function getMyApplication(applicantId: string): Promise<Application | null> {
  return delay(clone(db.applications.find((a) => a.applicant_id === applicantId) ?? null))
}

export async function listReviews(applicationId?: string): Promise<Review[]> {
  const rows = applicationId
    ? db.reviews.filter((r) => r.application_id === applicationId)
    : db.reviews
  return delay(clone(rows))
}

export async function listReviewsByReviewer(reviewerId: string): Promise<Review[]> {
  return delay(clone(db.reviews.filter((r) => r.reviewer_id === reviewerId)))
}

export async function listSlots(applicationId?: string): Promise<InterviewSlot[]> {
  const rows = applicationId
    ? db.slots.filter((s) => s.application_id === applicationId)
    : db.slots
  return delay(clone(rows))
}

/**
 * Upsert a reviewer's scores for one application at one stage. Partial saves are
 * allowed — a review only counts as complete once every dimension has a score.
 */
export async function saveReview(input: {
  application_id: string
  reviewer_id: string
  stage: Stage
  resume_score: number | null
  response_scores: Record<string, number | null>
  notes: string
  /** False keeps it a draft; true stamps `submitted_at`. */
  submit: boolean
}): Promise<Review> {
  const existing = db.reviews.find(
    (r) =>
      r.application_id === input.application_id &&
      r.reviewer_id === input.reviewer_id &&
      r.stage === input.stage,
  )

  const submitted_at = input.submit ? new Date().toISOString() : null

  if (existing) {
    existing.resume_score = input.resume_score
    existing.response_scores = { ...input.response_scores }
    existing.notes = input.notes
    existing.submitted_at = submitted_at
    return delay(clone(existing))
  }

  const created: Review = {
    id: `r_${Math.random().toString(36).slice(2, 8)}`,
    application_id: input.application_id,
    reviewer_id: input.reviewer_id,
    stage: input.stage,
    resume_score: input.resume_score,
    response_scores: { ...input.response_scores },
    notes: input.notes,
    submitted_at,
  }
  db.reviews.push(created)
  return delay(clone(created))
}

/** Admin action: push an application to the next stage in the funnel. */
export async function advanceStage(applicationId: string): Promise<Application> {
  const app = db.applications.find((a) => a.id === applicationId)
  if (!app) throw new Error(`No application ${applicationId}`)

  const next = STAGE_ORDER[STAGE_ORDER.indexOf(app.stage) + 1]
  if (next) {
    app.stage = next
    app.status = 'in_progress'
  }
  return delay(clone(app))
}

/** Admin action: record a final decision. */
export async function setStatus(
  applicationId: string,
  status: ApplicationStatus,
): Promise<Application> {
  const app = db.applications.find((a) => a.id === applicationId)
  if (!app) throw new Error(`No application ${applicationId}`)

  app.status = status
  if (status === 'accepted' || status === 'rejected') app.stage = 'decision'
  return delay(clone(app))
}

/**
 * Applicant-facing progress timeline. Derived rather than stored — the backend
 * will compute this the same way from stage + slots.
 */
export async function getTimeline(applicationId: string): Promise<TimelineEvent[]> {
  const app = db.applications.find((a) => a.id === applicationId)
  if (!app) return delay([])

  const slots = db.slots.filter((s) => s.application_id === applicationId)
  const currentIndex = STAGE_ORDER.indexOf(app.stage)

  const events = STAGE_ORDER.map((stage, i): TimelineEvent => {
    const slot = slots.find((s) => s.stage === stage)
    const state = i < currentIndex ? 'complete' : i === currentIndex ? 'current' : 'upcoming'

    let occurred_at: string | null = null
    let detail: string | null = null

    if (stage === 'applied') {
      occurred_at = app.submitted_at
      detail = 'Application received'
    } else if (slot) {
      occurred_at = slot.scheduled_at
      detail = `${slot.location} · with ${slot.interviewer_names.join(', ')}`
    } else if (stage === 'decision' && state === 'current') {
      detail = 'Decisions release October 13'
    }

    return { stage, state, occurred_at, detail }
  })

  return delay(events)
}

// ---------------------------------------------------------------------------
// Aggregates
// ---------------------------------------------------------------------------

/** An applicant "reached" every stage up to and including their current one. */
function reachedStage(app: Application, stage: Stage): boolean {
  return STAGE_ORDER.indexOf(app.stage) >= STAGE_ORDER.indexOf(stage)
}

function emptyByStage(): Record<Stage, Record<string, number>> {
  return Object.fromEntries(STAGE_ORDER.map((s) => [s, {}])) as Record<
    Stage,
    Record<string, number>
  >
}

/**
 * Demographic composition at each stage of the funnel, so a group that drops off
 * disproportionately between rounds is visible.
 *
 * Admin-only. Note that race/ethnicity is multi-select, so its counts total more
 * than the number of applicants — the UI labels that dimension accordingly.
 */
export async function getDemographics(): Promise<DemographicBreakdown[]> {
  const apps = db.applications.filter((a) => a.demographics)

  const gender: DemographicBreakdown = {
    dimension: 'Gender identity',
    categories: (['woman', 'man', 'nonbinary', 'self_described', 'undisclosed'] as const).map(
      (key) => ({ key, label: GENDER_LABELS[key] }),
    ),
    by_stage: emptyByStage(),
  }

  const race: DemographicBreakdown = {
    dimension: 'Race / ethnicity',
    categories: (
      [
        'asian',
        'black',
        'hispanic_latino',
        'mena',
        'native_american',
        'pacific_islander',
        'white',
        'undisclosed',
      ] as const
    ).map((key) => ({ key, label: RACE_LABELS[key] })),
    by_stage: emptyByStage(),
  }

  const firstGen: DemographicBreakdown = {
    dimension: 'First-generation status',
    categories: FIRST_GEN_LABEL_ORDER.map((key) => ({ key, label: FIRST_GEN_LABELS[key] })),
    by_stage: emptyByStage(),
  }

  const school: DemographicBreakdown = {
    dimension: 'School',
    categories: SCHOOL_ORDER.map((key) => ({ key, label: SCHOOL_LABELS[key] })),
    by_stage: emptyByStage(),
  }

  for (const stage of STAGE_ORDER) {
    for (const app of apps) {
      if (!reachedStage(app, stage)) continue
      const d = app.demographics!

      gender.by_stage[stage][d.gender] = (gender.by_stage[stage][d.gender] ?? 0) + 1
      firstGen.by_stage[stage][d.first_gen] = (firstGen.by_stage[stage][d.first_gen] ?? 0) + 1
      school.by_stage[stage][d.school] = (school.by_stage[stage][d.school] ?? 0) + 1
      for (const key of d.race_ethnicity) {
        race.by_stage[stage][key] = (race.by_stage[stage][key] ?? 0) + 1
      }
    }
  }

  return delay([gender, race, firstGen, school])
}

/** How many distinct applicants reached each stage — the funnel headline. */
export async function getFunnelCounts(): Promise<Record<Stage, number>> {
  const counts = Object.fromEntries(STAGE_ORDER.map((s) => [s, 0])) as Record<Stage, number>
  for (const stage of STAGE_ORDER) {
    counts[stage] = db.applications.filter((a) => reachedStage(a, stage)).length
  }
  return delay(counts)
}

/**
 * Per-reviewer grading progress for the admin progress screen.
 *
 * Members always appear, so an unassigned one is visible rather than missing.
 * Admins appear only once they have assignments — they can grade the whole pool
 * ad hoc, so a zero row for them would read as "caught up" rather than "not
 * carrying a queue".
 */
export async function getReviewerProgress(): Promise<ReviewerProgress[]> {
  const reviewers = db.users.filter(
    (u) =>
      u.role === 'member' ||
      (u.role === 'admin' &&
        db.applications.some((a) => a.assigned_reviewer_ids.includes(u.id))),
  )

  const rows = reviewers.map((reviewer): ReviewerProgress => {
    const assigned = db.applications.filter((a) =>
      a.assigned_reviewer_ids.includes(reviewer.id),
    )

    let complete = 0
    let inProgress = 0
    let notStarted = 0
    const scores: number[] = []
    let lastActivity: string | null = null

    for (const app of assigned) {
      const review = db.reviews.find(
        (r) =>
          r.application_id === app.id &&
          r.reviewer_id === reviewer.id &&
          r.stage === app.stage,
      )

      if (!review) {
        notStarted += 1
        continue
      }

      if (review.submitted_at && isComplete(review, PROMPT_IDS)) {
        complete += 1
        const overall = overallScore(review)
        if (overall !== null) scores.push(overall)
      } else {
        inProgress += 1
      }

      if (review.submitted_at && (!lastActivity || review.submitted_at > lastActivity)) {
        lastActivity = review.submitted_at
      }
    }

    return {
      reviewer,
      assigned: assigned.length,
      complete,
      in_progress: inProgress,
      not_started: notStarted,
      mean_score: scores.length
        ? scores.reduce((sum, n) => sum + n, 0) / scores.length
        : null,
      last_activity_at: lastActivity,
    }
  })

  return delay(clone(rows))
}
