import { apiGet, apiPost } from '../lib/api'
import { getPairwiseReviewerProgress } from './scoring'
import type {
  ApplicantPool,
  GradeCohort,
  PairwiseAssignmentSummary,
  PairwiseComparisonQueueItem,
  PairwiseComparisonReason,
  Role,
  Standing,
  User,
} from '../types'
import { computeRebalance, type RebalanceRow } from '../lib/pairwiseRebalance'
import {
  generatePairwisePlan,
  computeGraphConnectivity,
  planCoverage,
  REVIEWER_COMPARISON_CAP,
  COVERAGE_MIN,
  type CoveragePlan,
  type PairwisePlanResult,
} from '../lib/pairwiseMatching'

/**
 * Pairwise comparison reads and writes for the application (resume) round.
 */

function connectedComponents(
  appIds: string[],
  comparisons: { application_a_id: string; application_b_id: string }[],
): string[][] {
  return computeGraphConnectivity(appIds, comparisons).components
}

/**
 * The name-blind comparison queue. A member always gets their own; an admin
 * gets one reviewer's (`filterReviewerId`) or everyone's (null). The Worker
 * masks every name and picks the resume each candidate shows.
 */
export async function listPairwiseQueue(
  cycleId: string,
  _reviewerId: string,
  role: Role,
  filterReviewerId?: string | null,
): Promise<PairwiseComparisonQueueItem[]> {
  const params = new URLSearchParams({ cycle_id: cycleId })
  if (role === 'admin' && filterReviewerId) params.set('reviewer_id', filterReviewerId)
  return apiGet<PairwiseComparisonQueueItem[]>(`/api/pairwise/queue?${params}`)
}

/**
 * Submits a completed pairwise comparison to Supabase.
 */
export async function submitPairwiseComparison(input: {
  comparisonId: string
  winnerApplicationId: string
  reasonTags: PairwiseComparisonReason[]
  notes: string
}): Promise<void> {
  // Migrated behind the service (Slice 4). The server loads the comparison under
  // RLS (own only), validates the winner is one of the two applications, and
  // enforces reviewer ownership. Signature unchanged (ApplicationCompare.tsx
  // untouched).
  await apiPost(`/api/pairwise/comparisons/${input.comparisonId}/submit`, {
    winnerApplicationId: input.winnerApplicationId,
    reasonTags: input.reasonTags,
    notes: input.notes,
  })
}

/**
 * Everything the admin pairwise tools plan from, in one request: the cycle's
 * comparisons, its applications and every staff account. The Worker streams it
 * straight from one database function (it used to be ~60 paginated reads on a
 * large cycle). Calls within a few seconds share one request, so a screen
 * that asks three questions of it downloads it once; a write passes `fresh`.
 */
interface PairwiseSnapshot {
  comparisons: {
    id: string
    pool: ApplicantPool
    reviewer_id: string
    application_a_id: string
    application_b_id: string
    submitted_at: string | null
  }[]
  applications: {
    id: string
    pool: ApplicantPool
    cohort: GradeCohort
    standing: Standing | null
    grad_year: number
    stage: string
    status: string
  }[]
  reviewers: { id: string; full_name: string; email: string; role: Role; is_active: boolean }[]
}

/**
 * On the wire each table is its column names once plus one array per row —
 * about a third smaller than an object per row repeating every key.
 */
interface WireTable {
  columns: string[]
  rows: unknown[][]
}

/** Rows back into objects, keyed by the column names the server sent. */
function fromRows<T>(table: WireTable): T[] {
  return table.rows.map((row) => {
    const obj: Record<string, unknown> = {}
    table.columns.forEach((column, i) => {
      obj[column] = row[i]
    })
    return obj as T
  })
}

const SNAPSHOT_TTL_MS = 5_000
const snapshots = new Map<string, { at: number; value: Promise<PairwiseSnapshot> }>()

function loadPairwiseSnapshot(cycleId: string, fresh = false): Promise<PairwiseSnapshot> {
  const hit = snapshots.get(cycleId)
  if (!fresh && hit && Date.now() - hit.at < SNAPSHOT_TTL_MS) return hit.value
  const value = apiGet<Record<'comparisons' | 'applications' | 'reviewers', WireTable>>(
    `/api/pairwise/snapshot?cycle_id=${encodeURIComponent(cycleId)}`,
  ).then((wire) => ({
    comparisons: fromRows<PairwiseSnapshot['comparisons'][number]>(wire.comparisons),
    applications: fromRows<PairwiseSnapshot['applications'][number]>(wire.applications),
    reviewers: fromRows<PairwiseSnapshot['reviewers'][number]>(wire.reviewers),
  }))
  snapshots.set(cycleId, { at: Date.now(), value })
  value.catch(() => snapshots.delete(cycleId))
  return value
}

const inPool = (pool: ApplicantPool | 'all') => (row: { pool: ApplicantPool }) =>
  pool === 'all' || row.pool === pool

/** Applications still in the resume round and not withdrawn — who gets compared. */
const eligible = (snap: PairwiseSnapshot, pool: ApplicantPool | 'all') =>
  snap.applications.filter((a) => a.stage === 'application' && a.status !== 'withdrawn' && inPool(pool)(a))

/**
 * Builds the graph connectivity and coverage summary for admin rankings.
 */
export async function getPairwiseSummary(
  cycleId: string,
  pool: ApplicantPool | 'all',
  targetCoverage: number,
  fresh = false,
): Promise<PairwiseAssignmentSummary> {
  const [snap, progress] = await Promise.all([
    loadPairwiseSnapshot(cycleId, fresh),
    // Per-reviewer progress comes from the same pairwise_reviewer_progress() RPC
    // the Graders and Team screens read, scoped to the same pool, so the three
    // screens cannot disagree about who has judged how many. (Coverage and
    // connectivity below are computed from the raw comparison graph — they
    // have no second consumer to drift against.)
    getPairwiseReviewerProgress(cycleId, pool === 'all' ? undefined : pool),
  ])

  const compList = snap.comparisons.filter(inPool(pool))
  const appIds = eligible(snap, pool).map((a) => a.id)

  const coverage = new Map<string, number>(appIds.map((id) => [id, 0]))
  for (const c of compList) {
    if (coverage.has(c.application_a_id)) {
      coverage.set(c.application_a_id, (coverage.get(c.application_a_id) ?? 0) + 1)
    }
    if (coverage.has(c.application_b_id)) {
      coverage.set(c.application_b_id, (coverage.get(c.application_b_id) ?? 0) + 1)
    }
  }

  const components = connectedComponents(appIds, compList)

  const reviewerLoad = progress.map((p) => ({
    reviewer: p.reviewer as User,
    assigned: p.assigned,
    submitted: p.submitted,
    open: p.open,
  }))

  const totalAssigned = reviewerLoad.reduce((s, r) => s + r.assigned, 0)
  const totalSubmitted = reviewerLoad.reduce((s, r) => s + r.submitted, 0)

  return {
    pool,
    target_comparisons_per_applicant: targetCoverage,
    created: 0,
    total: totalAssigned,
    submitted: totalSubmitted,
    open: totalAssigned - totalSubmitted,
    total_applicants: appIds.length,
    connected_components: components.length,
    largest_component_size: components[0]?.length ?? 0,
    disconnected_applicant_ids: components.slice(1).flat(),
    low_coverage_applicant_ids: [...coverage.entries()]
      .filter(([, count]) => count < targetCoverage)
      .map(([id]) => id),
    reviewer_load: reviewerLoad,
  }
}

/**
 * Assigned comparison count per applicant — how many pairwise comparisons each
 * candidate currently appears in, regardless of whether they've been judged.
 * (The `application_rankings` RPC's `comparison_count` only counts *submitted*
 * comparisons, so it reads 0 before judging begins; this answers "how many
 * comparisons does this candidate get?".)
 */
export async function getAssignedComparisonCounts(
  cycleId: string,
  pool: ApplicantPool | 'all',
): Promise<Map<string, number>> {
  const snap = await loadPairwiseSnapshot(cycleId)
  const counts = new Map<string, number>()
  for (const c of snap.comparisons.filter(inPool(pool))) {
    counts.set(c.application_a_id, (counts.get(c.application_a_id) ?? 0) + 1)
    counts.set(c.application_b_id, (counts.get(c.application_b_id) ?? 0) + 1)
  }
  return counts
}

/**
 * Total number of pairwise comparisons generated for a pool (the whole cohort's
 * comparison count, judged or not). Comparisons are tagged by pool, so this is
 * scoped by pool rather than fine cohort.
 */
export async function getPoolComparisonCount(
  cycleId: string,
  pool: ApplicantPool | 'all',
): Promise<number> {
  const snap = await loadPairwiseSnapshot(cycleId)
  return snap.comparisons.filter(inPool(pool)).length
}

const GRADE_RANK: Record<GradeCohort, number> = {
  freshman: 1,
  sophomore: 2,
  junior_transfer: 3,
  junior: 4,
  senior: 5,
}

/** A plan, and the coverage it was planned for. */
export type PairwisePreview = PairwisePlanResult & { coveragePlan: CoveragePlan }

/** Why a blocked coverage plan cannot run, in the words the admin sees. */
export function blockedCoverageMessage(plan: CoveragePlan): string {
  const reviewers = `${plan.reviewers} active reviewer${plan.reviewers === 1 ? '' : 's'}`
  return (
    `${reviewers} have room for ${plan.capacity} more comparisons, but ${COVERAGE_MIN} per ` +
    `candidate needs ${plan.pairsNeeded}. Add ${plan.extraReviewersNeeded} more ` +
    `reviewer${plan.extraReviewersNeeded === 1 ? '' : 's'} to generate.`
  )
}

/**
 * Plans the next batch from a snapshot: who reviews, how many comparisons per
 * candidate they can carry, and the pairs (#164).
 *
 * Deactivated accounts never get comparisons, even when no one was picked —
 * they cannot sign in to judge them, so every pair given to one is a pair that
 * never comes back. Coverage is not an input: the reviewers' room under the
 * 80-comparison cap decides it, between 8 and 12, the same calculation the
 * Settings strip shows live.
 *
 * Every comparison a reviewer holds in the cycle counts toward their cap,
 * judged or not and whatever pool, so a second Generate cannot take anyone
 * past it.
 */
function planFromSnapshot(
  snap: PairwiseSnapshot,
  input: {
    cycleId: string
    pool: ApplicantPool | 'all'
    activeReviewerIds?: string[]
    mode?: 'full' | 'top_up'
  },
): PairwisePreview {
  const { cycleId, pool, activeReviewerIds, mode = 'full' } = input
  const apps = eligible(snap, pool)
  if (apps.length < 2) {
    throw new Error('At least 2 candidates in this pool are required to generate comparisons.')
  }

  const picked = activeReviewerIds ? new Set(activeReviewerIds) : null
  const reviewers = snap.reviewers.filter((r) => r.is_active && (!picked || picked.has(r.id)))
  if (reviewers.length === 0) {
    throw new Error('No active reviewers selected. Please select at least one reviewer.')
  }

  const coverage = new Map<string, number>()
  const load = new Map<string, number>()
  for (const c of snap.comparisons) {
    load.set(c.reviewer_id, (load.get(c.reviewer_id) ?? 0) + 1)
    if (!inPool(pool)(c)) continue
    coverage.set(c.application_a_id, (coverage.get(c.application_a_id) ?? 0) + 1)
    coverage.set(c.application_b_id, (coverage.get(c.application_b_id) ?? 0) + 1)
  }

  const coveragePlan = planCoverage({
    candidates: apps,
    currentCoverage: coverage,
    reviewerLoads: reviewers.map((r) => ({ id: r.id, assigned: load.get(r.id) ?? 0 })),
  })
  if (coveragePlan.blocked || coveragePlan.coverage === null) {
    throw new Error(blockedCoverageMessage(coveragePlan))
  }

  const plan = generatePairwisePlan({
    cycleId,
    candidates: apps.map((a) => ({ id: a.id, pool: a.pool, cohort: a.cohort })),
    reviewers: reviewers.map((m) => ({ id: m.id, name: m.full_name })),
    existingPairs: snap.comparisons,
    targetComparisons: coveragePlan.coverage,
    mode,
    maxPerReviewer: REVIEWER_COMPARISON_CAP,
  })
  return { ...plan, coveragePlan }
}

/**
 * Generates balanced pairwise comparison pairs and assigns them across active members.
 *
 * Peers are matched strictly within their academic grade cohort:
 * - Freshmen vs Freshmen
 * - Sophomores vs Sophomores
 * - Juniors vs Juniors
 * - Junior Transfers vs Junior Transfers
 * - Seniors vs Seniors
 *
 * If a cohort has an odd number of candidates or lacks enough peers to fulfill
 * the target comparisons, it falls back to the next closest grade WITHIN the
 * same applicant_pool. It never pairs across pools: application_rankings()
 * solves each pool separately and discards any comparison that spans them, so a
 * cross-pool pair would cost a reviewer a judgment that could never count.
 *
 * Plans from a fresh snapshot, so the coverage and the cap are checked against
 * the database as it is now rather than as the screen last read it.
 */
export async function generatePairwiseAssignments(input: {
  cycleId: string
  pool: ApplicantPool | 'all'
  activeReviewerIds?: string[]
  mode?: 'full' | 'top_up'
}): Promise<PairwiseAssignmentSummary & { coveragePlan: CoveragePlan }> {
  const snap = await loadPairwiseSnapshot(input.cycleId, true)
  const plan = planFromSnapshot(snap, input)

  if (plan.newPairs.length > 0) {
    await apiPost('/api/pairwise/assignments', { assignments: plan.newPairs })
  }

  const target = plan.coveragePlan.coverage ?? COVERAGE_MIN
  const summary = await getPairwiseSummary(input.cycleId, input.pool, target, true)
  summary.created = plan.newPairs.length
  return { ...summary, coveragePlan: plan.coveragePlan }
}

/**
 * Simulates pairwise assignment generation in memory without writing to database.
 */
export async function previewPairwiseAssignments(input: {
  cycleId: string
  pool: ApplicantPool | 'all'
  activeReviewerIds?: string[]
  mode?: 'full' | 'top_up'
}): Promise<PairwisePreview> {
  const snap = await loadPairwiseSnapshot(input.cycleId, true)
  return planFromSnapshot(snap, input)
}

/**
 * Safely removes surplus unsubmitted comparisons exceeding target coverage.
 */
export async function prunePairwiseAssignments(input: {
  cycleId: string
  targetCoverage: number
}): Promise<{ pruned: number }> {
  return apiPost('/api/pairwise/prune', input)
}

/**
 * Reassigns all unsubmitted comparisons from one reviewer across designated active reviewers.
 */
export async function reassignReviewerQueue(input: {
  cycleId: string
  fromReviewerId: string
  targetReviewerIds: string[]
}): Promise<{ moved: number; totalOpen: number }> {
  return apiPost('/api/pairwise/reassign-reviewer', input)
}

/**
 * Moves OPEN (unsubmitted) comparisons to level each member's TOTAL comparison
 * count — submitted + open — across the whole cycle, so a mid-cycle joiner stops
 * trailing early joiners AND a member who has already judged far more than their
 * share is handed nothing further (their open rows are released to the others
 * instead). Submitted work is frozen, so it acts as a floor: credit for judgments
 * already made comes off that member's remaining queue.
 *
 * Balancing is whole-cycle by total load (pool does not partition it); the
 * returned summary is scoped to `pool` only for the on-screen display, to mirror
 * `generatePairwiseAssignments`. Completed judgments are never moved.
 */
export async function rebalancePairwiseAssignments(input: {
  cycleId: string
  targetComparisonsPerApplicant: number
  /**
   * Who shares the open work. Anyone else gives up all of theirs, which is how
   * someone who dropped out is relieved of it.
   */
  reviewerIds: string[]
}): Promise<PairwiseAssignmentSummary> {
  const { cycleId, targetComparisonsPerApplicant, reviewerIds } = input

  // Migration 054 moved the rebalance APPLY into the database because the plan
  // could not be trusted at scale. The plan itself is still computed here, from
  // the whole cycle in one snapshot — a partial view would balance load across
  // part of the cycle and silently leave reviewers uneven.
  const snap = await loadPairwiseSnapshot(cycleId, true)
  const rows: RebalanceRow[] = snap.comparisons
  const cohortById = new Map<string, GradeCohort>(snap.applications.map((a) => [a.id, a.cohort]))
  const chosen = new Set(reviewerIds)
  const memberIds = snap.reviewers.filter((m) => m.is_active && chosen.has(m.id)).map((m) => m.id)
  if (memberIds.length === 0) {
    throw new Error('No active reviewers selected. Please select at least one reviewer.')
  }

  // Bucket every comparison by its cohort. Pairs are normally cohort-homogeneous;
  // a mixed pair (cohort fallback at generation time) is assigned to the MORE
  // SENIOR candidate's cohort (higher GRADE_RANK).
  const buckets = new Map<GradeCohort, RebalanceRow[]>()
  for (const row of rows) {
    const ca = cohortById.get(row.application_a_id)
    const cb = cohortById.get(row.application_b_id)
    const cohort: GradeCohort =
      ca && cb ? (GRADE_RANK[ca] >= GRADE_RANK[cb] ? ca : cb) : ca ?? cb ?? 'freshman'
    const list = buckets.get(cohort) ?? []
    list.push(row)
    buckets.set(cohort, list)
  }

  // Balance each cohort independently across all members, so every member ends
  // up with an even share of every cohort's TOTAL work. Per-cohort submitted
  // counts are the floors, so a member who has already judged a lot of one
  // cohort stops receiving from that cohort while still taking work in others.
  const reassignments: { id: string; to: string }[] = []
  for (const bucketRows of buckets.values()) {
    const result = computeRebalance(bucketRows, memberIds)
    for (const r of result.reassignments) reassignments.push({ id: r.id, to: r.to })
  }

  // The server applies defensively against live state and may skip moves that
  // would collide with the unique constraint, so trust its `moved` count rather
  // than the proposed count.
  let moved = 0
  if (reassignments.length > 0) {
    const res = await apiPost<{ moved?: number; skipped?: number }>(
      '/api/pairwise/rebalance',
      { reassignments: reassignments.map((r) => ({ id: r.id, reviewer_id: r.to })) },
    )
    moved = res?.moved ?? reassignments.length
  }

  const summary = await getPairwiseSummary(cycleId, 'all', targetComparisonsPerApplicant, true)
  summary.moved = moved
  return summary
}
