import { supabase } from '../lib/supabase'
import { apiPost } from '../lib/api'
import { getSignedDocumentUrls } from '../lib/documents'
import { getPairwiseReviewerProgress } from './scoring'
import type {
  ApplicantPool,
  EssayResponse,
  GradeCohort,
  PairwiseApplicationSummary,
  PairwiseAssignmentSummary,
  PairwiseComparison,
  PairwiseComparisonQueueItem,
  PairwiseComparisonReason,
  Role,
  Standing,
  User,
} from '../types'
import { computeRebalance, type RebalanceRow } from '../lib/pairwiseRebalance'
import { fetchAllRows } from '../lib/pagination'

/**
 * Pairwise comparison reads and writes for the application (resume) round.
 */

function connectedComponents(
  appIds: string[],
  comparisons: { application_a_id: string; application_b_id: string }[],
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

/**
 * Loads the name-blind comparison queue for a reviewer.
 * Reads through reviewer_applications view to guarantee name-blinding during Round 1.
 */
export async function listPairwiseQueue(
  cycleId: string,
  reviewerId: string,
  role: Role,
  filterReviewerId?: string | null,
): Promise<PairwiseComparisonQueueItem[]> {
  let query = supabase
    .from('pairwise_comparisons')
    .select('id, cycle_id, reviewer_id, pool, application_a_id, application_b_id, winner_application_id, reason_tags, notes, assigned_at, submitted_at')
    .eq('cycle_id', cycleId)

  const targetReviewer = role !== 'admin' ? reviewerId : filterReviewerId
  if (targetReviewer) {
    query = query.eq('reviewer_id', targetReviewer)
  }

  const { data: comparisons, error: compErr } = await query
  if (compErr) throw new Error(compErr.message)
  if (!comparisons || comparisons.length === 0) return []

  const appIds = Array.from(
    new Set(comparisons.flatMap((c) => [c.application_a_id, c.application_b_id])),
  )

  // Query reviewer_applications (name-masked view)
  const { data: appRows, error: appErr } = await supabase
    .from('reviewer_applications')
    .select('id, display_code, cohort, pool, grad_year, standing, majors, gpa, submitted_at')
    .in('id', appIds)
  if (appErr) throw new Error(appErr.message)

  // Query redacted resume documents
  const { data: docRows } = await supabase
    .from('documents')
    .select('application_id, kind, storage_path')
    .in('application_id', appIds)

  const docPaths = (docRows ?? []).map((d) => d.storage_path).filter(Boolean)
  const signedUrlMap = await getSignedDocumentUrls(docPaths)

  const docsByApp = new Map<string, string>()
  for (const doc of docRows ?? []) {
    if (doc.kind === 'name_blocked_resume' || doc.kind === 'resume') {
      if (!docsByApp.has(doc.application_id) || doc.kind === 'name_blocked_resume') {
        const resolved = signedUrlMap.get(doc.storage_path) ?? doc.storage_path
        docsByApp.set(doc.application_id, resolved)
      }
    }
  }

  // Query written responses
  const { data: respRows, error: respErr } = await supabase
    .from('application_responses')
    .select('application_id, answer, question:questions(id, prompt, position)')
    .in('application_id', appIds)
  if (respErr) throw new Error(respErr.message)

  const responsesByApp = new Map<string, EssayResponse[]>()
  for (const r of (respRows ?? []) as any[]) {
    const list = responsesByApp.get(r.application_id) ?? []
    list.push({
      prompt_id: r.question.id,
      prompt: r.question.prompt,
      answer: r.answer,
    })
    responsesByApp.set(r.application_id, list)
  }

  const appSummaries = new Map<string, PairwiseApplicationSummary>()
  for (const row of appRows ?? []) {
    const cohort = row.cohort as GradeCohort
    appSummaries.set(row.id, {
      id: row.id,
      display_code: row.display_code || `Candidate ${row.id.slice(-4).toUpperCase()}`,
      applicant_pool: row.pool as ApplicantPool,
      standing: row.standing as Standing | undefined,
      cohort,
      grad_year: row.grad_year,
      major: row.majors || 'Undeclared',
      gpa: Number(row.gpa),
      name_blocked_resume_url: docsByApp.get(row.id) ?? '#',
      responses: responsesByApp.get(row.id) ?? [],
      submitted_at: row.submitted_at,
    })
  }

  const items: PairwiseComparisonQueueItem[] = []
  for (const c of comparisons) {
    const appA = appSummaries.get(c.application_a_id)
    const appB = appSummaries.get(c.application_b_id)
    if (!appA || !appB) continue

    const comparison: PairwiseComparison = {
      id: c.id,
      reviewer_id: c.reviewer_id,
      stage: 'application',
      pool: c.pool as ApplicantPool,
      application_a_id: c.application_a_id,
      application_b_id: c.application_b_id,
      winner_application_id: c.winner_application_id ?? null,
      reason_tags: (c.reason_tags ?? []) as PairwiseComparisonReason[],
      notes: c.notes ?? '',
      submitted_at: c.submitted_at ?? null,
    }

    items.push({
      comparison,
      application_a: appA,
      application_b: appB,
    })
  }

  return items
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
 * Builds the graph connectivity and coverage summary for admin rankings.
 */
export async function getPairwiseSummary(
  cycleId: string,
  pool: ApplicantPool | 'all',
  targetCoverage: number,
): Promise<PairwiseAssignmentSummary> {
  const comparisons = await fetchAllRows<{
    id: string
    pool: ApplicantPool
    application_a_id: string
    application_b_id: string
    reviewer_id: string
    submitted_at: string | null
  }>(() => {
    let q = supabase
      .from('pairwise_comparisons')
      .select('id, pool, application_a_id, application_b_id, reviewer_id, submitted_at')
      .eq('cycle_id', cycleId)
    if (pool !== 'all') q = q.eq('pool', pool)
    return q.order('id')
  })

  const apps = await fetchAllRows<{ id: string; pool: ApplicantPool }>(() => {
    let q = supabase
      .from('applications')
      .select('id, pool')
      .eq('cycle_id', cycleId)
      .eq('stage', 'application')
      .neq('status', 'withdrawn')
    if (pool !== 'all') q = q.eq('pool', pool)
    return q.order('id')
  })

  // Per-reviewer progress comes from the same pairwise_reviewer_progress() RPC
  // the Graders and Team screens read, scoped to the same pool, so the three
  // screens cannot disagree about who has judged how many. (Coverage and
  // connectivity below are still computed here from the raw comparison graph —
  // they have no second consumer to drift against.)
  const progress = await getPairwiseReviewerProgress(
    cycleId,
    pool === 'all' ? undefined : pool,
  )

  const compList = comparisons
  const appList = apps
  const appIds = appList.map((a) => a.id)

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
  const data = await fetchAllRows<{ application_a_id: string; application_b_id: string }>(() => {
    let q = supabase
      .from('pairwise_comparisons')
      .select('id, application_a_id, application_b_id')
      .eq('cycle_id', cycleId)
    if (pool !== 'all') q = q.eq('pool', pool)
    return q.order('id')
  })

  const counts = new Map<string, number>()
  for (const c of data) {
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
  let query = supabase
    .from('pairwise_comparisons')
    .select('*', { count: 'exact', head: true })
    .eq('cycle_id', cycleId)
  if (pool !== 'all') query = query.eq('pool', pool)

  const { count, error } = await query
  if (error) throw new Error(error.message)
  return count ?? 0
}

const GRADE_RANK: Record<GradeCohort, number> = {
  freshman: 1,
  sophomore: 2,
  junior_transfer: 3,
  junior: 4,
  senior: 5,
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
 */
export async function generatePairwiseAssignments(input: {
  cycleId: string
  pool: ApplicantPool | 'all'
  targetComparisonsPerApplicant: number
}): Promise<PairwiseAssignmentSummary> {
  const { cycleId, pool, targetComparisonsPerApplicant } = input

  // Fetch eligible candidates with standing and graduation year
  const apps = await fetchAllRows<{
    id: string
    pool: ApplicantPool
    standing: Standing | null
    grad_year: number
    cohort: GradeCohort
  }>(() => {
    let q = supabase
      .from('applications')
      .select('id, pool, standing, grad_year, cohort')
      .eq('cycle_id', cycleId)
      .eq('stage', 'application')
      .neq('status', 'withdrawn')
    if (pool !== 'all') q = q.eq('pool', pool)
    return q.order('id')
  })
  if (apps.length < 2) {
    throw new Error('At least 2 candidates in this pool are required to generate comparisons.')
  }

  // Fetch staff reviewers
  const members = await fetchAllRows<{ id: string; full_name: string; email: string; role: Role }>(
    () =>
      supabase
        .from('users')
        .select('id, full_name, email, role')
        .in('role', ['admin', 'member'])
        .order('id'),
  )
  if (members.length === 0) {
    throw new Error('No club members found to assign comparisons to.')
  }

  // Fetch existing comparisons
  // Unpaginated, this read stopped at PostgREST's 1000-row cap, so on a cycle
  // with more comparisons than that the "already assigned" set came back
  // incomplete: `appPairCount` under-counted coverage and the generator
  // over-produced, with the surplus silently swallowed by the upsert's
  // ignoreDuplicates. Same cap that migration 054 worked around for rebalance.
  const existing = await fetchAllRows<{
    reviewer_id: string
    application_a_id: string
    application_b_id: string
  }>(() =>
    supabase
      .from('pairwise_comparisons')
      .select('id, reviewer_id, application_a_id, application_b_id')
      .eq('cycle_id', cycleId)
      .order('id'),
  )

  const existingPairs = new Set<string>()
  const reviewerCounts = new Map<string, number>(members.map((m) => [m.id, 0]))

  for (const c of existing) {
    existingPairs.add(`${c.reviewer_id}__${c.application_a_id}__${c.application_b_id}`)
    reviewerCounts.set(c.reviewer_id, (reviewerCounts.get(c.reviewer_id) ?? 0) + 1)
  }

  interface CandidateInfo {
    id: string
    pool: ApplicantPool
    standing?: Standing
    grad_year: number
    cohort: GradeCohort
  }

  const candidateList: CandidateInfo[] = apps.map((a) => ({
    id: a.id,
    pool: a.pool as ApplicantPool,
    standing: a.standing as Standing | undefined,
    grad_year: a.grad_year,
    cohort: a.cohort as GradeCohort,
  }))

  const appPairCount = new Map<string, number>(candidateList.map((c) => [c.id, 0]))

  // Count existing comparisons per applicant
  for (const c of existing) {
    if (appPairCount.has(c.application_a_id)) {
      appPairCount.set(c.application_a_id, (appPairCount.get(c.application_a_id) ?? 0) + 1)
    }
    if (appPairCount.has(c.application_b_id)) {
      appPairCount.set(c.application_b_id, (appPairCount.get(c.application_b_id) ?? 0) + 1)
    }
  }

  const newRows: {
    cycle_id: string
    reviewer_id: string
    pool: ApplicantPool
    application_a_id: string
    application_b_id: string
  }[] = []

  // Generate pairs round by round until target coverage is met
  for (let round = 0; round < targetComparisonsPerApplicant; round++) {
    // Sort applicants by least number of existing comparisons
    const sortedCandidates = [...candidateList].sort(
      (a, b) => (appPairCount.get(a.id) ?? 0) - (appPairCount.get(b.id) ?? 0),
    )

    for (let i = 0; i < sortedCandidates.length; i++) {
      const candA = sortedCandidates[i]
      if ((appPairCount.get(candA.id) ?? 0) >= targetComparisonsPerApplicant) continue

      // Rank all other candidates by:
      // 1. Exact cohort distance (Sophomore vs Sophomore, Junior vs Junior, etc.)
      // 2. Next closest grade if exact peers are exhausted
      // 3. Lowest comparisons on candidate B
      // Partners must share candA's applicant_pool. application_rankings() solves
      // one pool at a time, drawing its candidate set from `applications.pool` and
      // then requiring BOTH sides of a comparison to be in that set. A mixed
      // freshman/sophomore_plus pair satisfies neither solve: tagged
      // 'sophomore_plus', it still has a freshman who is absent from the
      // sophomore_plus candidate set. Such pairs used to be generated, assigned
      // and judged, then silently dropped from the ranking. Never create one.
      const eligiblePartners = sortedCandidates
        .filter((candB) => candB.id !== candA.id && candB.pool === candA.pool)
        .sort((candB1, candB2) => {
          const dist1 = Math.abs(GRADE_RANK[candA.cohort] - GRADE_RANK[candB1.cohort])
          const dist2 = Math.abs(GRADE_RANK[candA.cohort] - GRADE_RANK[candB2.cohort])
          if (dist1 !== dist2) return dist1 - dist2

          const count1 = appPairCount.get(candB1.id) ?? 0
          const count2 = appPairCount.get(candB2.id) ?? 0
          if (count1 !== count2) return count1 - count2

          return candB1.id.localeCompare(candB2.id)
        })

      for (const candB of eligiblePartners) {
        const [first, second] = candA.id < candB.id ? [candA.id, candB.id] : [candB.id, candA.id]

        // Find member with lightest queue
        const sortedReviewers = [...members].sort(
          (r1, r2) => (reviewerCounts.get(r1.id) ?? 0) - (reviewerCounts.get(r2.id) ?? 0),
        )

        const chosenReviewer = sortedReviewers.find(
          (r) => !existingPairs.has(`${r.id}__${first}__${second}`),
        )

        if (chosenReviewer) {
          existingPairs.add(`${chosenReviewer.id}__${first}__${second}`)
          reviewerCounts.set(
            chosenReviewer.id,
            (reviewerCounts.get(chosenReviewer.id) ?? 0) + 1,
          )
          appPairCount.set(candA.id, (appPairCount.get(candA.id) ?? 0) + 1)
          appPairCount.set(candB.id, (appPairCount.get(candB.id) ?? 0) + 1)

          // Both sides share a pool (enforced by the partner filter), so the
          // comparison is tagged with it and always matches the solve that reads it.
          const assignedPool: ApplicantPool = candA.pool

          newRows.push({
            cycle_id: cycleId,
            reviewer_id: chosenReviewer.id,
            pool: assignedPool,
            application_a_id: first,
            application_b_id: second,
          })
          break
        }
      }
    }
  }

  if (newRows.length > 0) {
    await apiPost('/api/pairwise/assignments', { assignments: newRows })
  }

  const summary = await getPairwiseSummary(cycleId, pool, targetComparisonsPerApplicant)
  summary.created = newRows.length
  return summary
}

/**
 * Redistributes OPEN (unsubmitted) comparisons to level each member's total open
 * load across the whole cycle — so a mid-cycle joiner stops trailing early
 * joiners. Balancing is whole-cycle by total load (pool does not partition it);
 * the returned summary is scoped to `pool` only for the on-screen display, to
 * mirror `generatePairwiseAssignments`. Completed judgments are never moved.
 */
export async function rebalancePairwiseAssignments(input: {
  cycleId: string
  targetComparisonsPerApplicant: number
}): Promise<PairwiseAssignmentSummary> {
  const { cycleId, targetComparisonsPerApplicant } = input

  // Migration 054 moved the rebalance APPLY into the database because the plan
  // could not be trusted at scale. The plan itself is still computed here, so
  // these reads must be paginated too — a truncated read balances load across a
  // partial view of the cycle and silently leaves reviewers uneven.
  const rows = await fetchAllRows<RebalanceRow>(() =>
    supabase
      .from('pairwise_comparisons')
      .select('id, reviewer_id, application_a_id, application_b_id, submitted_at')
      .eq('cycle_id', cycleId)
      .order('id'),
  )

  // Each candidate's cohort, so comparisons can be balanced cohort by cohort.
  const apps = await fetchAllRows<{ id: string; cohort: GradeCohort }>(() =>
    supabase.from('applications').select('id, cohort').eq('cycle_id', cycleId).order('id'),
  )
  const cohortById = new Map<string, GradeCohort>(apps.map((a) => [a.id, a.cohort]))

  const members = await fetchAllRows<{ id: string }>(() =>
    supabase.from('users').select('id').in('role', ['admin', 'member']).order('id'),
  )
  const memberIds = members.map((m) => m.id)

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

  // Balance each cohort's open comparisons independently across all members, so
  // every member ends up with an even share from every cohort.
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

  const summary = await getPairwiseSummary(cycleId, 'all', targetComparisonsPerApplicant)
  summary.moved = moved
  return summary
}
