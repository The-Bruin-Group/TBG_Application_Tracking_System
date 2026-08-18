import type {
  AdminOverview,
  Application,
  ApplicationStatus,
  ApplicantPool,
  CalibratedRanking,
  AttentionItem,
  Cycle,
  DemographicBreakdown,
  InterviewSlot,
  PairwiseApplicationSummary,
  PairwiseAssignmentSummary,
  PairwiseComparison,
  PairwiseComparisonQueueItem,
  PairwiseComparisonReason,
  Review,
  ReviewerProgress,
  Role,
  Stage,
  TeamMember,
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
  PROMPTS,
  SCHOOL_ORDER,
  applications as seedApplications,
  categoryIdsFor,
  currentCycle,
  interviewSlots as seedSlots,
  pairwiseComparisons as seedPairwiseComparisons,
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
  users: seedUsers.map((u) => ({ ...u })),
  applications: seedApplications.map((a) => ({ ...a })),
  reviews: seedReviews.map((r) => ({ ...r, scores: { ...r.scores } })),
  pairwiseComparisons: seedPairwiseComparisons.map((c) => ({
    ...c,
    reason_tags: [...c.reason_tags],
  })),
  slots: [...seedSlots],
  cycle: { ...currentCycle },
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

/** Reviewer-safe payload for name-blind application comparisons. */
function forPairwiseReviewer(app: Application): PairwiseApplicationSummary {
  return {
    id: app.id,
    display_code: `Candidate ${app.id.slice(2)}`,
    applicant_pool: applicantPoolFor(app.grad_year),
    grad_year: app.grad_year,
    major: app.major,
    gpa: app.gpa,
    name_blocked_resume_url: app.name_blocked_resume_url ?? '#',
    responses: app.responses,
    submitted_at: app.submitted_at,
  }
}

/** Fall 2026 mock-cycle pool logic. The real backend should derive this per cycle. */
function applicantPoolFor(gradYear: number): ApplicantPool {
  return gradYear >= 2030 ? 'freshman' : 'sophomore_plus'
}

function pairKey(a: string, b: string): string {
  return [a, b].sort().join('__')
}

function connectedComponents(
  appIds: string[],
  comparisons: PairwiseComparison[],
): string[][] {
  const adjacency = new Map(appIds.map((id) => [id, new Set<string>()]))
  for (const comparison of comparisons) {
    if (
      !adjacency.has(comparison.application_a_id) ||
      !adjacency.has(comparison.application_b_id)
    ) {
      continue
    }
    adjacency.get(comparison.application_a_id)!.add(comparison.application_b_id)
    adjacency.get(comparison.application_b_id)!.add(comparison.application_a_id)
  }

  const seen = new Set<string>()
  const components: string[][] = []

  for (const id of appIds) {
    if (seen.has(id)) continue
    const stack = [id]
    const component: string[] = []
    seen.add(id)

    while (stack.length > 0) {
      const current = stack.pop()!
      component.push(current)
      for (const next of adjacency.get(current) ?? []) {
        if (seen.has(next)) continue
        seen.add(next)
        stack.push(next)
      }
    }

    components.push(component)
  }

  return components.sort((a, b) => b.length - a.length)
}

function componentMap(components: string[][]): Map<string, number> {
  const map = new Map<string, number>()
  components.forEach((component, index) => {
    component.forEach((id) => map.set(id, index))
  })
  return map
}

export async function listUsers(): Promise<User[]> {
  return delay(clone(db.users))
}

export async function getCycle(): Promise<Cycle> {
  return delay(clone(db.cycle))
}

/**
 * Admin action: move the whole club to a different round.
 *
 * This is the cycle's stage, not an applicant's — it changes what everyone is
 * grading against, so it is deliberately a separate call from `advanceStage`.
 */
export async function setCycleStage(stage: Stage): Promise<Cycle> {
  db.cycle = { ...db.cycle, current_stage: stage }
  return delay(clone(db.cycle))
}

export async function advanceCycle(): Promise<Cycle> {
  const next = STAGE_ORDER[STAGE_ORDER.indexOf(db.cycle.current_stage) + 1]
  if (next) db.cycle = { ...db.cycle, current_stage: next }
  return delay(clone(db.cycle))
}

/**
 * The club's accounts and how much grading each is carrying. Applicants are
 * excluded — they are not team, and their role is not an admin's to change.
 */
export async function listTeam(): Promise<TeamMember[]> {
  const rows = db.users
    .filter((u) => u.role !== 'applicant')
    .map((user) => ({
      user,
      assigned: db.applications.filter((a) => a.assigned_reviewer_ids.includes(user.id))
        .length,
      submitted: db.reviews.filter(
        (r) => r.reviewer_id === user.id && r.submitted_at !== null,
      ).length,
    }))
  return delay(clone(rows))
}

/**
 * Admin action: change someone's role. Real enforcement lives in FastAPI — this
 * only decides what the UI offers.
 */
export async function setUserRole(userId: string, role: Role): Promise<User> {
  const user = db.users.find((u) => u.id === userId)
  if (!user) throw new Error(`No user ${userId}`)
  user.role = role
  return delay(clone(user))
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

/** Applicant view: the one application belonging to this user. */
export async function getMyApplication(applicantId: string): Promise<Application | null> {
  return delay(clone(db.applications.find((a) => a.applicant_id === applicantId) ?? null))
}

export async function createApplication(
  input: Partial<Application> & {
    applicant_id: string
    why_tbg?: string
    why_consulting?: string
  },
): Promise<Application> {
  // The form sends the two essays as flat fields; fold them into `responses`
  // (keyed by the same prompt ids the grading screen scores against).
  const responses =
    input.responses ??
    [
      { prompt_id: PROMPTS[0].id, prompt: PROMPTS[0].prompt, answer: input.why_tbg ?? '' },
      { prompt_id: PROMPTS[1].id, prompt: PROMPTS[1].prompt, answer: input.why_consulting ?? '' },
    ]

  const created: Application = {
    id: `a_${String(db.applications.length + 1).padStart(3, '0')}`,
    applicant_id: input.applicant_id,
    full_name:
      [input.first_name, input.middle_name, input.last_name]
        .filter((part) => part && part.trim())
        .join(' ') || 'Unknown Applicant',
    first_name: input.first_name,
    middle_name: input.middle_name,
    last_name: input.last_name,
    email: input.email ?? '',
    phone: input.phone,
    grad_year: input.grad_year ?? new Date().getFullYear(),
    standing: input.standing,
    major: input.major ?? input.majors?.split(',')[0]?.trim() ?? '',
    majors: input.majors,
    minor: input.minor,
    gpa: input.gpa ?? 0,
    gpa_type: input.gpa_type,
    hear_about: input.hear_about,
    resume_filename: input.resume_filename,
    name_blocked_resume_filename: input.name_blocked_resume_filename,
    headshot_filename: input.headshot_filename,
    additional_comments: input.additional_comments,
    submitted_at: new Date().toISOString(),
    stage: 'application',
    status: 'in_progress',
    resume_url: input.resume_url ?? (input.resume_filename ? '/resume-placeholder.pdf' : '#'),
    name_blocked_resume_url:
      input.name_blocked_resume_url ?? (input.name_blocked_resume_filename ? '/resume-placeholder.pdf' : undefined),
    responses,
    assigned_reviewer_ids: input.assigned_reviewer_ids ?? [],
    demographics: input.demographics,
  }

  db.applications.push(created)
  return delay(clone(created))
}

export async function updateApplication(
  applicationId: string,
  input: Partial<Application>,
): Promise<Application> {
  const app = db.applications.find((a) => a.id === applicationId)
  if (!app) throw new Error(`No application ${applicationId}`)

  const updated = Object.assign(app, {
    ...input,
    full_name:
      input.first_name || input.last_name
        ? `${input.first_name ?? app.first_name ?? ''} ${input.last_name ?? app.last_name ?? ''}`.trim()
        : app.full_name,
    major: input.majors ? input.majors.split(',')[0].trim() : app.major,
    resume_url: input.resume_url ?? (input.resume_filename ? '/resume-placeholder.pdf' : app.resume_url),
    name_blocked_resume_url:
      input.name_blocked_resume_url ??
      (input.name_blocked_resume_filename ? '/resume-placeholder.pdf' : app.name_blocked_resume_url),
  })

  return delay(clone(updated))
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

// ---------------------------------------------------------------------------
// Application-stage pairwise comparisons
// ---------------------------------------------------------------------------

/**
 * Name-blind comparison queue. Members only receive their assigned pairs; admins
 * can inspect the full graph for QA and coverage checks.
 */
export async function listPairwiseComparisonQueue(
  reviewerId: string,
  role: Role,
): Promise<PairwiseComparisonQueueItem[]> {
  const comparisons = db.pairwiseComparisons.filter(
    (c) => role === 'admin' || c.reviewer_id === reviewerId,
  )

  const rows = comparisons.flatMap((comparison): PairwiseComparisonQueueItem[] => {
    const applicationA = db.applications.find((a) => a.id === comparison.application_a_id)
    const applicationB = db.applications.find((a) => a.id === comparison.application_b_id)
    if (!applicationA || !applicationB) return []

    return [
      {
        comparison,
        application_a: forPairwiseReviewer(applicationA),
        application_b: forPairwiseReviewer(applicationB),
      },
    ]
  })

  return delay(clone(rows))
}

export async function submitPairwiseComparison(input: {
  comparison_id: string
  reviewer_id: string
  role: Role
  winner_application_id: string
  reason_tags: PairwiseComparisonReason[]
  notes: string
}): Promise<PairwiseComparison> {
  const comparison = db.pairwiseComparisons.find((c) => c.id === input.comparison_id)
  if (!comparison) throw new Error(`No comparison ${input.comparison_id}`)
  if (input.role !== 'admin' && comparison.reviewer_id !== input.reviewer_id) {
    throw new Error('Reviewer cannot submit this comparison')
  }
  if (
    input.winner_application_id !== comparison.application_a_id &&
    input.winner_application_id !== comparison.application_b_id
  ) {
    throw new Error('Winner must be one of the assigned applications')
  }

  comparison.winner_application_id = input.winner_application_id
  comparison.reason_tags = [...input.reason_tags]
  comparison.notes = input.notes
  comparison.submitted_at = new Date().toISOString()

  return delay(clone(comparison))
}

function pairwiseAssignmentSummary(
  pool: ApplicantPool | 'all',
  targetComparisonsPerApplicant: number,
  created: number,
): PairwiseAssignmentSummary {
  const comparisons = db.pairwiseComparisons.filter(
    (c) => pool === 'all' || c.pool === pool,
  )
  const eligibleApps = db.applications.filter(
    (a) =>
      a.status !== 'withdrawn' &&
      a.stage === 'application' &&
      (pool === 'all' || applicantPoolFor(a.grad_year) === pool),
  )
  const coverage = new Map(eligibleApps.map((app) => [app.id, 0]))
  const components = connectedComponents(
    eligibleApps.map((app) => app.id),
    comparisons,
  )

  for (const comparison of comparisons) {
    coverage.set(
      comparison.application_a_id,
      (coverage.get(comparison.application_a_id) ?? 0) + 1,
    )
    coverage.set(
      comparison.application_b_id,
      (coverage.get(comparison.application_b_id) ?? 0) + 1,
    )
  }

  const reviewerLoad = db.users
    .filter((user) => user.role === 'member')
    .map((reviewer) => {
      const assigned = comparisons.filter((c) => c.reviewer_id === reviewer.id)
      const submitted = assigned.filter((c) => c.submitted_at !== null)
      const lastActivity = submitted.reduce<string | null>(
        (latest, c) =>
          latest === null || (c.submitted_at as string) > latest
            ? c.submitted_at
            : latest,
        null,
      )
      return {
        reviewer,
        assigned: assigned.length,
        submitted: submitted.length,
        open: assigned.length - submitted.length,
        last_activity_at: lastActivity,
      }
    })

  return {
    pool,
    target_comparisons_per_applicant: targetComparisonsPerApplicant,
    created,
    total: comparisons.length,
    submitted: comparisons.filter((c) => c.submitted_at !== null).length,
    open: comparisons.filter((c) => c.submitted_at === null).length,
    connected_components: components.length,
    largest_component_size: components[0]?.length ?? 0,
    disconnected_applicant_ids: components.slice(1).flat(),
    low_coverage_applicant_ids: [...coverage.entries()]
      .filter(([, count]) => count < targetComparisonsPerApplicant)
      .map(([id]) => id),
    reviewer_load: reviewerLoad,
  }
}

export async function getPairwiseAssignmentSummary(
  pool: ApplicantPool | 'all' = 'all',
  targetComparisonsPerApplicant = 3,
): Promise<PairwiseAssignmentSummary> {
  return delay(clone(pairwiseAssignmentSummary(pool, targetComparisonsPerApplicant, 0)))
}

/**
 * Mock assignment generator for name-blind application review.
 *
 * This creates same-pool applicant pairs until every application in scope has
 * the requested comparison coverage, assigning each new pair to the member with
 * the lightest current comparison load.
 */
export async function generatePairwiseAssignments(input: {
  pool?: ApplicantPool | 'all'
  target_comparisons_per_applicant?: number
}): Promise<PairwiseAssignmentSummary> {
  const pool = input.pool ?? 'all'
  const target = input.target_comparisons_per_applicant ?? 3
  const reviewers = db.users.filter((user) => user.role === 'member')
  if (reviewers.length === 0) {
    return delay(clone(pairwiseAssignmentSummary(pool, target, 0)))
  }

  const eligibleApps = db.applications.filter(
    (a) =>
      a.status !== 'withdrawn' &&
      a.stage === 'application' &&
      (pool === 'all' || applicantPoolFor(a.grad_year) === pool),
  )

  const existingPairKeys = new Set(
    db.pairwiseComparisons
      .filter((c) => pool === 'all' || c.pool === pool)
      .map((c) => pairKey(c.application_a_id, c.application_b_id)),
  )
  const coverage = new Map(eligibleApps.map((app) => [app.id, 0]))
  const reviewerLoad = new Map(
    reviewers.map((reviewer) => [
      reviewer.id,
      db.pairwiseComparisons.filter((c) => c.reviewer_id === reviewer.id).length,
    ]),
  )

  for (const comparison of db.pairwiseComparisons) {
    if (pool !== 'all' && comparison.pool !== pool) continue
    coverage.set(
      comparison.application_a_id,
      (coverage.get(comparison.application_a_id) ?? 0) + 1,
    )
    coverage.set(
      comparison.application_b_id,
      (coverage.get(comparison.application_b_id) ?? 0) + 1,
    )
  }

  let created = 0
  let guard = 0

  while (
    [...coverage.values()].some((count) => count < target) &&
    guard < eligibleApps.length * target * 4
  ) {
    guard += 1

    const candidates = [...eligibleApps].sort((a, b) => {
      const byCoverage = (coverage.get(a.id) ?? 0) - (coverage.get(b.id) ?? 0)
      if (byCoverage !== 0) return byCoverage
      return a.id.localeCompare(b.id)
    })
    const a = candidates.find((app) => (coverage.get(app.id) ?? 0) < target)
    if (!a) break
    const aPool = applicantPoolFor(a.grad_year)

    const components = connectedComponents(
      eligibleApps.map((app) => app.id),
      db.pairwiseComparisons.filter((c) => pool === 'all' || c.pool === pool),
    )
    const componentsByApplicant = componentMap(components)

    const b =
      candidates.find(
        (app) =>
          app.id !== a.id &&
          applicantPoolFor(app.grad_year) === aPool &&
          (coverage.get(app.id) ?? 0) < target &&
          componentsByApplicant.get(app.id) !== componentsByApplicant.get(a.id) &&
          !existingPairKeys.has(pairKey(a.id, app.id)),
      ) ??
      candidates.find(
        (app) =>
          app.id !== a.id &&
          applicantPoolFor(app.grad_year) === aPool &&
          componentsByApplicant.get(app.id) !== componentsByApplicant.get(a.id) &&
          !existingPairKeys.has(pairKey(a.id, app.id)),
      ) ??
      candidates.find(
        (app) =>
          app.id !== a.id &&
          applicantPoolFor(app.grad_year) === aPool &&
          !existingPairKeys.has(pairKey(a.id, app.id)),
      )

    if (!b) break

    const reviewer = [...reviewers].sort((left, right) => {
      const byLoad =
        (reviewerLoad.get(left.id) ?? 0) - (reviewerLoad.get(right.id) ?? 0)
      if (byLoad !== 0) return byLoad
      return left.full_name.localeCompare(right.full_name)
    })[0]

    const comparison: PairwiseComparison = {
      id: `pc_${String(db.pairwiseComparisons.length + 1).padStart(3, '0')}`,
      reviewer_id: reviewer.id,
      stage: 'application',
      pool: aPool,
      application_a_id: a.id,
      application_b_id: b.id,
      winner_application_id: null,
      reason_tags: [],
      notes: '',
      submitted_at: null,
    }

    db.pairwiseComparisons.push(comparison)
    existingPairKeys.add(pairKey(a.id, b.id))
    coverage.set(a.id, (coverage.get(a.id) ?? 0) + 1)
    coverage.set(b.id, (coverage.get(b.id) ?? 0) + 1)
    reviewerLoad.set(reviewer.id, (reviewerLoad.get(reviewer.id) ?? 0) + 1)
    created += 1
  }

  return delay(clone(pairwiseAssignmentSummary(pool, target, created)))
}

function bradleyTerryScores(
  appIds: string[],
  comparisons: PairwiseComparison[],
): Map<string, number> {
  const theta = new Map(appIds.map((id) => [id, 0]))
  const learningRate = 0.08
  const regularization = 0.2
  const iterations = 200

  for (let i = 0; i < iterations; i += 1) {
    const gradient = new Map(appIds.map((id) => [id, 0]))

    for (const comparison of comparisons) {
      const winnerId = comparison.winner_application_id
      if (!winnerId) continue
      const loserId =
        winnerId === comparison.application_a_id
          ? comparison.application_b_id
          : comparison.application_a_id
      if (!theta.has(winnerId) || !theta.has(loserId)) continue

      const winnerTheta = theta.get(winnerId) ?? 0
      const loserTheta = theta.get(loserId) ?? 0
      const winnerProbability = 1 / (1 + Math.exp(loserTheta - winnerTheta))
      const residual = 1 - winnerProbability

      gradient.set(winnerId, (gradient.get(winnerId) ?? 0) + residual)
      gradient.set(loserId, (gradient.get(loserId) ?? 0) - residual)
    }

    for (const id of appIds) {
      const current = theta.get(id) ?? 0
      const regularizedGradient = (gradient.get(id) ?? 0) - regularization * current
      theta.set(id, current + learningRate * regularizedGradient)
    }
  }

  const mean =
    appIds.reduce((sum, id) => sum + (theta.get(id) ?? 0), 0) / Math.max(appIds.length, 1)

  return new Map(
    appIds.map((id) => {
      const centered = (theta.get(id) ?? 0) - mean
      return [id, 1 / (1 + Math.exp(-centered))]
    }),
  )
}

/**
 * Admin ranking preview using a small Bradley-Terry solver over submitted
 * pairwise comparisons. The real backend can replace this with a more rigorous
 * implementation while keeping the response shape unchanged.
 */
export async function getApplicationRankings(
  pool?: ApplicantPool,
): Promise<CalibratedRanking[]> {
  const apps = db.applications.filter(
    (a) =>
      a.status !== 'withdrawn' &&
      a.stage === 'application' &&
      (!pool || applicantPoolFor(a.grad_year) === pool),
  )
  const records = new Map(
    apps.map((app) => [
      app.id,
      {
        application_id: app.id,
        pool: applicantPoolFor(app.grad_year),
        rank: 0,
        score: 0,
        wins: 0,
        losses: 0,
        comparison_count: 0,
        uncertainty: 1,
      },
    ]),
  )

  for (const comparison of db.pairwiseComparisons) {
    if (!comparison.submitted_at || !comparison.winner_application_id) continue
    if (pool && comparison.pool !== pool) continue

    const loserId =
      comparison.winner_application_id === comparison.application_a_id
        ? comparison.application_b_id
        : comparison.application_a_id
    const winner = records.get(comparison.winner_application_id)
    const loser = records.get(loserId)

    if (winner) {
      winner.wins += 1
      winner.comparison_count += 1
    }
    if (loser) {
      loser.losses += 1
      loser.comparison_count += 1
    }
  }

  const submittedComparisons = db.pairwiseComparisons.filter(
    (comparison) =>
      comparison.submitted_at !== null &&
      comparison.winner_application_id !== null &&
      (!pool || comparison.pool === pool),
  )
  const scoresByPool = new Map<ApplicantPool, Map<string, number>>()

  for (const candidatePool of ['freshman', 'sophomore_plus'] as const) {
    const poolAppIds = apps
      .filter((app) => applicantPoolFor(app.grad_year) === candidatePool)
      .map((app) => app.id)
    const poolComparisons = submittedComparisons.filter(
      (comparison) => comparison.pool === candidatePool,
    )
    scoresByPool.set(candidatePool, bradleyTerryScores(poolAppIds, poolComparisons))
  }

  const rows = [...records.values()].map((row) => ({
    ...row,
    score: scoresByPool.get(row.pool)?.get(row.application_id) ?? 0.5,
    uncertainty: 1 / Math.sqrt(row.comparison_count + 1),
  }))

  rows.sort((a, b) => {
    if (a.pool !== b.pool) return a.pool.localeCompare(b.pool)
    if (a.score !== b.score) return b.score - a.score
    if (a.comparison_count !== b.comparison_count) {
      return b.comparison_count - a.comparison_count
    }
    return a.application_id.localeCompare(b.application_id)
  })

  let currentPool: ApplicantPool | null = null
  let rank = 0
  for (const row of rows) {
    if (row.pool !== currentPool) {
      currentPool = row.pool
      rank = 1
    } else {
      rank += 1
    }
    row.rank = rank
  }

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
  /** category id → 1–5. Categories depend on the round; see `ROUND_CONFIG`. */
  scores: Record<string, number | null>
  /** note-field id → free text. Fields depend on the round; see `ROUND_CONFIG`. */
  note_fields: Record<string, string>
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
    existing.scores = { ...input.scores }
    existing.note_fields = { ...input.note_fields }
    existing.submitted_at = submitted_at
    return delay(clone(existing))
  }

  const created: Review = {
    id: `r_${Math.random().toString(36).slice(2, 8)}`,
    application_id: input.application_id,
    reviewer_id: input.reviewer_id,
    stage: input.stage,
    scores: { ...input.scores },
    note_fields: { ...input.note_fields },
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

    if (stage === 'application') {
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
  return delay(clone(reviewerProgress()))
}

function reviewerPool(): User[] {
  return db.users.filter(
    (u) =>
      u.role === 'member' ||
      (u.role === 'admin' &&
        db.applications.some((a) => a.assigned_reviewer_ids.includes(u.id))),
  )
}

function reviewerProgress(): ReviewerProgress[] {
  const reviewers = reviewerPool()

  return reviewers.map((reviewer): ReviewerProgress => {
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

      if (review.submitted_at && isComplete(review, categoryIdsFor(app.stage))) {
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
}

/** True once a reviewer has actually finished and submitted their pass. */
function isSubmittedAndComplete(review: Review): boolean {
  return review.submitted_at !== null && isComplete(review, categoryIdsFor(review.stage))
}

/**
 * Everything the admin home screen shows, computed in one pass.
 *
 * The counts are all scoped to the *cycle's* current round rather than to each
 * applicant's own stage — an admin opening this screen is asking "is this round
 * finishable", not "how is the pipeline doing overall".
 */
export async function getAdminOverview(): Promise<AdminOverview> {
  const stage = db.cycle.current_stage
  const active = db.applications.filter((a) => a.status !== 'withdrawn')
  // Sitting in the round *and* still live in it — someone already rejected at
  // this stage is not work anyone still has to do.
  const inRound = active.filter(
    (a) => a.stage === stage && a.status !== 'accepted' && a.status !== 'rejected',
  )

  const reviewsFor = (appId: string) =>
    db.reviews.filter((r) => r.application_id === appId && r.stage === stage)

  const reviewed = inRound.filter((a) => reviewsFor(a.id).some(isSubmittedAndComplete))
  const untouched = inRound.filter((a) => reviewsFor(a.id).length === 0)
  const drafts = db.reviews.filter((r) => r.stage === stage && r.submitted_at === null)
  const undecided = active.filter(
    (a) => a.status !== 'accepted' && a.status !== 'rejected',
  )

  const progress = reviewerProgress()
  const submittedByReviewer = (id: string) =>
    db.reviews.filter((r) => r.reviewer_id === id && isSubmittedAndComplete(r)).length

  const notStarted = progress.filter((p) => submittedByReviewer(p.reviewer.id) === 0)
  const behind = progress.filter((p) => p.in_progress + p.not_started > 0)
  const totalReviews = db.reviews.filter(isSubmittedAndComplete).length

  const attention: AttentionItem[] = [
    {
      key: 'awaiting_first_review',
      title: 'Applicants nobody has opened',
      detail: 'Not a single review started on them this round.',
      count: untouched.length,
      tone: untouched.length > 0 ? 'warn' : 'ok',
      to: '/grade',
    },
    {
      key: 'drafts',
      title: 'Reviews left in draft',
      detail: 'Scored but never submitted, so they do not count yet.',
      count: drafts.length,
      tone: drafts.length > 0 ? 'warn' : 'ok',
      to: '/grade',
    },
    {
      key: 'undecided',
      title: 'Applicants without a decision',
      detail: 'Still moving through the funnel — advance, accept, or reject.',
      count: undecided.length,
      tone: 'ok',
      to: '/applicants',
    },
    {
      key: 'not_started',
      title: 'Graders who have not started',
      detail: 'Team members with zero submitted reviews.',
      count: notStarted.length,
      tone: notStarted.length > 0 ? 'warn' : 'ok',
      to: '/grading-progress',
    },
    {
      key: 'behind',
      title: 'Graders behind on their queue',
      detail: 'Assigned applicants they have not finished.',
      count: behind.length,
      tone: behind.length > 0 ? 'warn' : 'ok',
      to: '/grading-progress',
    },
  ]

  const overview: AdminOverview = {
    cycle: { ...db.cycle },
    applicants: active.length,
    in_round: inRound.length,
    reviewed: reviewed.length,
    awaiting_review: inRound.length - reviewed.length,
    undecided: undecided.length,
    graders_total: progress.length,
    graders_active: progress.length - notStarted.length,
    graders_behind: behind.length,
    graders_not_started: notStarted.length,
    total_reviews: totalReviews,
    attention,
  }

  return delay(clone(overview))
}
