import type { ApplicantPool, GradeCohort } from '../types/index'

export interface PairwiseCandidate {
  id: string
  pool: ApplicantPool
  cohort: GradeCohort
}

export interface PairwiseReviewer {
  id: string
  name?: string
}

export interface ExistingPair {
  id?: string
  reviewer_id: string
  application_a_id: string
  application_b_id: string
  submitted_at?: string | null
}

export interface GeneratedPair {
  cycle_id?: string
  reviewer_id: string
  pool: ApplicantPool
  application_a_id: string
  application_b_id: string
}

export interface PairwisePlanInput {
  cycleId?: string
  candidates: PairwiseCandidate[]
  reviewers: PairwiseReviewer[]
  existingPairs?: ExistingPair[]
  activeReviewerIds?: string[]
  targetComparisons: number
  mode?: 'full' | 'top_up'
  /**
   * The most comparisons any one reviewer may hold in the cycle, finished or
   * not, counting what they already have. A reviewer at the cap is passed
   * over; when every active reviewer is at it, generation stops. Omit for no
   * cap (the maintenance tools, which may exceed it, plan without one).
   */
  maxPerReviewer?: number
}

export interface ReviewerLoadSummary {
  reviewerId: string
  reviewerName?: string
  assignedCount: number
}

export interface PairwisePlanResult {
  newPairs: GeneratedPair[]
  reviewerLoad: ReviewerLoadSummary[]
  summary: {
    totalCandidates: number
    totalNewPairs: number
    connectedComponents: number
    lowCoverageCandidates: string[]
    connectivityByPool?: Record<string, ReturnType<typeof computeGraphConnectivity>>
    /** True when generation stopped because every active reviewer hit the cap. */
    capacityExhausted: boolean
  }
}

/** The most comparisons one reviewer is given in a cycle by Generate (#164). */
export const REVIEWER_COMPARISON_CAP = 80
/** Coverage below this is too thin to rank on: Generate refuses rather than plan it. */
export const COVERAGE_MIN = 8
/** Coverage is never planned above this, however many reviewers there are. */
export const COVERAGE_MAX = 12

export interface CoverageCapacityInput {
  /** The candidates to be compared: the round's eligible applications. */
  candidates: { id: string; pool: ApplicantPool }[]
  /** Comparisons each candidate already appears in, finished or not. */
  currentCoverage: Map<string, number>
  /** Every reviewer who will get new comparisons, with what they already hold. */
  reviewerLoads: { id: string; assigned: number }[]
  cap?: number
  min?: number
  max?: number
}

export interface CoveragePlan {
  /** Comparisons per candidate to plan for, or null when even the minimum won't fit. */
  coverage: number | null
  /** Slots left across the active reviewers before each hits the cap. */
  capacity: number
  /** New comparisons the chosen coverage needs (the minimum's, when blocked). */
  pairsNeeded: number
  reviewers: number
  blocked: boolean
  /** Reviewers to add, each with a full cap free, before the minimum fits. */
  extraReviewersNeeded: number
}

/**
 * New comparisons needed to bring every candidate up to `coverage`.
 *
 * Each comparison serves two candidates of the same pool, so a pool needs half
 * its total shortfall, rounded up. That is a floor, not a promise — two
 * candidates short of target cannot always be paired (they may already share
 * every reviewer) — but the reviewer cap is what the planner can actually run
 * out of, and the planner reports any candidate it leaves short.
 */
export function pairsToReachCoverage(
  candidates: { id: string; pool: ApplicantPool }[],
  currentCoverage: Map<string, number>,
  coverage: number,
): number {
  const shortfallByPool = new Map<ApplicantPool, { short: number; size: number }>()
  for (const c of candidates) {
    const entry = shortfallByPool.get(c.pool) ?? { short: 0, size: 0 }
    entry.short += Math.max(0, coverage - (currentCoverage.get(c.id) ?? 0))
    entry.size += 1
    shortfallByPool.set(c.pool, entry)
  }
  let pairs = 0
  for (const { short, size } of shortfallByPool.values()) {
    if (size >= 2) pairs += Math.ceil(short / 2)
  }
  return pairs
}

/**
 * How many comparisons per candidate the active reviewers can carry (#164).
 *
 * Every reviewer is capped at `cap` comparisons in the cycle, finished or not,
 * so the reviewers' remaining room — not an admin's guess — decides coverage:
 * the highest value in [min, max] whose new comparisons fit. Below `min` the
 * plan is blocked, and the answer says how many more reviewers would unblock it.
 */
export function planCoverage(input: CoverageCapacityInput): CoveragePlan {
  const {
    candidates,
    currentCoverage,
    reviewerLoads,
    cap = REVIEWER_COMPARISON_CAP,
    min = COVERAGE_MIN,
    max = COVERAGE_MAX,
  } = input

  const capacity = reviewerLoads.reduce((sum, r) => sum + Math.max(0, cap - r.assigned), 0)
  const need = (c: number) => pairsToReachCoverage(candidates, currentCoverage, c)

  for (let c = max; c >= min; c--) {
    const pairsNeeded = need(c)
    if (pairsNeeded <= capacity) {
      return {
        coverage: c,
        capacity,
        pairsNeeded,
        reviewers: reviewerLoads.length,
        blocked: false,
        extraReviewersNeeded: 0,
      }
    }
  }

  const pairsNeeded = need(min)
  return {
    coverage: null,
    capacity,
    pairsNeeded,
    reviewers: reviewerLoads.length,
    blocked: true,
    extraReviewersNeeded: Math.ceil((pairsNeeded - capacity) / cap),
  }
}

export const GRADE_RANK: Record<GradeCohort, number> = {
  freshman: 1,
  sophomore: 2,
  junior_transfer: 3,
  junior: 4,
  senior: 5,
}

/** A comparison's identity whichever way round the two are given. */
export function pairKey(a: string, b: string): string {
  return a < b ? `${a}__${b}` : `${b}__${a}`
}

/** How many of these comparisons each applicant appears in; absent means none. */
export function countComparisons(
  comparisons: { application_a_id: string; application_b_id: string }[],
): Map<string, number> {
  const counts = new Map<string, number>()
  for (const c of comparisons) {
    counts.set(c.application_a_id, (counts.get(c.application_a_id) ?? 0) + 1)
    counts.set(c.application_b_id, (counts.get(c.application_b_id) ?? 0) + 1)
  }
  return counts
}

/**
 * Computes connected components across a set of applicants given their comparison edges.
 */
export function computeGraphConnectivity(
  appIds: string[],
  comparisons: { application_a_id: string; application_b_id: string }[],
): {
  components: string[][]
  isConnected: boolean
  largestComponentSize: number
} {
  const adjacency = new Map<string, Set<string>>(appIds.map((id) => [id, new Set<string>()]))
  for (const c of comparisons) {
    if (adjacency.has(c.application_a_id) && adjacency.has(c.application_b_id)) {
      adjacency.get(c.application_a_id)!.add(c.application_b_id)
      adjacency.get(c.application_b_id)!.add(c.application_a_id)
    }
  }

  const seen = new Set<string>()
  const components: string[][] = []

  for (const id of appIds) {
    if (seen.has(id)) continue
    const stack = [id]
    const comp: string[] = []
    seen.add(id)

    while (stack.length > 0) {
      const curr = stack.pop()!
      comp.push(curr)
      for (const next of adjacency.get(curr) ?? []) {
        if (!seen.has(next)) {
          seen.add(next)
          stack.push(next)
        }
      }
    }
    components.push(comp)
  }

  components.sort((a, b) => b.length - a.length)

  return {
    components,
    isConnected: components.length <= 1,
    largestComponentSize: components[0]?.length ?? 0,
  }
}

/**
 * Two-phase pairing engine:
 * 1. Spanning Bridge Phase: links adjacent grade cohorts within multi-cohort pools
 *    (e.g., sophomore_plus) to guarantee graph connectivity for Bradley-Terry calibration.
 * 2. Intra-Cohort Peer Phase: fills remaining comparisons prioritizing exact cohort (distance = 0).
 */
export function generatePairwisePlan(input: PairwisePlanInput): PairwisePlanResult {
  const {
    cycleId,
    candidates,
    reviewers,
    existingPairs = [],
    activeReviewerIds,
    targetComparisons,
    mode = 'full',
    maxPerReviewer = Infinity,
  } = input

  const activeReviewers = reviewers.filter((r) =>
    activeReviewerIds ? activeReviewerIds.includes(r.id) : true,
  )

  if (activeReviewers.length === 0) {
    throw new Error('At least one active reviewer must be selected to generate comparisons.')
  }

  const activeReviewerSet = new Set(activeReviewers.map((r) => r.id))

  // Track candidate cohorts and existing assignments
  const candidateCohortMap = new Map<string, GradeCohort>(candidates.map((c) => [c.id, c.cohort]))
  const existingPairSet = new Set<string>()
  const appPairCount = new Map<string, number>(candidates.map((c) => [c.id, 0]))
  const reviewerLoadMap = new Map<string, number>(reviewers.map((r) => [r.id, 0]))
  const candidatePairCounts = new Map<string, number>()
  const cohortBridgeSet = new Set<string>()

  function recordCohortBridge(idA: string, idB: string) {
    const cA = candidateCohortMap.get(idA)
    const cB = candidateCohortMap.get(idB)
    if (cA && cB && cA !== cB) {
      cohortBridgeSet.add(pairKey(cA, cB))
    }
  }

  for (const p of existingPairs) {
    const [first, second] =
      p.application_a_id < p.application_b_id
        ? [p.application_a_id, p.application_b_id]
        : [p.application_b_id, p.application_a_id]
    const key = pairKey(first, second)
    existingPairSet.add(`${p.reviewer_id}__${key}`)
    candidatePairCounts.set(key, (candidatePairCounts.get(key) ?? 0) + 1)
    recordCohortBridge(first, second)

    if (appPairCount.has(first)) {
      appPairCount.set(first, (appPairCount.get(first) ?? 0) + 1)
    }
    if (appPairCount.has(second)) {
      appPairCount.set(second, (appPairCount.get(second) ?? 0) + 1)
    }
    if (reviewerLoadMap.has(p.reviewer_id)) {
      reviewerLoadMap.set(p.reviewer_id, (reviewerLoadMap.get(p.reviewer_id) ?? 0) + 1)
    }
  }

  const newPairs: GeneratedPair[] = []

  // Room left under the cap across every active reviewer. Once it reaches zero
  // no pair can be placed, so the loops below stop instead of scanning every
  // reviewer for every remaining candidate and partner to find that out.
  let remainingCapacity = activeReviewers.reduce(
    (sum, r) => sum + Math.max(0, maxPerReviewer - (reviewerLoadMap.get(r.id) ?? 0)),
    0,
  )

  // Assign pair helper - uses O(R) linear scan with zero allocations
  function tryAssignPair(candA: PairwiseCandidate, candB: PairwiseCandidate): boolean {
    if (remainingCapacity <= 0) return false
    if (candA.id === candB.id || candA.pool !== candB.pool) return false
    const [first, second] =
      candA.id < candB.id ? [candA.id, candB.id] : [candB.id, candA.id]
    const key = pairKey(first, second)

    // Find active reviewer with lightest queue who doesn't hold this pair
    let chosenReviewer: PairwiseReviewer | null = null
    let minLoad = Infinity

    for (const r of activeReviewers) {
      if (existingPairSet.has(`${r.id}__${key}`)) continue
      const load = reviewerLoadMap.get(r.id) ?? 0
      if (load >= maxPerReviewer) continue
      if (load < minLoad) {
        minLoad = load
        chosenReviewer = r
      }
    }

    if (!chosenReviewer) return false

    existingPairSet.add(`${chosenReviewer.id}__${key}`)
    candidatePairCounts.set(key, (candidatePairCounts.get(key) ?? 0) + 1)
    reviewerLoadMap.set(chosenReviewer.id, (reviewerLoadMap.get(chosenReviewer.id) ?? 0) + 1)
    remainingCapacity -= 1
    appPairCount.set(candA.id, (appPairCount.get(candA.id) ?? 0) + 1)
    appPairCount.set(candB.id, (appPairCount.get(candB.id) ?? 0) + 1)
    recordCohortBridge(candA.id, candB.id)

    newPairs.push({
      cycle_id: cycleId,
      reviewer_id: chosenReviewer.id,
      pool: candA.pool,
      application_a_id: first,
      application_b_id: second,
    })

    return true
  }

  // Partition candidates by pool
  const poolMap = new Map<ApplicantPool, PairwiseCandidate[]>()
  for (const c of candidates) {
    const list = poolMap.get(c.pool) ?? []
    list.push(c)
    poolMap.set(c.pool, list)
  }

  /**
   * Each pool's cohort grouping, built once. Pools are planned side by side
   * below rather than one after the other: filled pool-by-pool, a capacity
   * that ran out partway left the last pool with nothing at all — under the
   * reviewer cap, 0 comparisons for some candidates and 10 for others. Round
   * by round across every pool, running out costs every candidate alike.
   */
  const poolContexts: {
    poolCandidates: PairwiseCandidate[]
    cohortMap: Map<GradeCohort, PairwiseCandidate[]>
    presentCohorts: GradeCohort[]
  }[] = []

  for (const poolCandidates of poolMap.values()) {
    if (poolCandidates.length < 2) continue

    // Group candidates by cohort within the pool
    const cohortMap = new Map<GradeCohort, PairwiseCandidate[]>()
    for (const c of poolCandidates) {
      const list = cohortMap.get(c.cohort) ?? []
      list.push(c)
      cohortMap.set(c.cohort, list)
    }

    const presentCohorts = [...cohortMap.keys()].sort(
      (c1, c2) => GRADE_RANK[c1] - GRADE_RANK[c2],
    )

    // =========================================================================
    // PHASE 1: Spanning Tree Bridges (link adjacent cohorts in multi-cohort pools)
    // =========================================================================
    if (presentCohorts.length > 1) {
      for (let i = 0; i < presentCohorts.length - 1; i++) {
        const cohort1 = presentCohorts[i]
        const cohort2 = presentCohorts[i + 1]
        const group1 = cohortMap.get(cohort1) ?? []
        const group2 = cohortMap.get(cohort2) ?? []

        if (group1.length === 0 || group2.length === 0) continue

        const bridgeKey = pairKey(cohort1, cohort2)
        if (!cohortBridgeSet.has(bridgeKey)) {
          // Create bridge connection between adjacent cohorts with lowest coverage
          const sortedG1 = [...group1].sort(
            (a, b) => (appPairCount.get(a.id) ?? 0) - (appPairCount.get(b.id) ?? 0),
          )
          const sortedG2 = [...group2].sort(
            (a, b) => (appPairCount.get(a.id) ?? 0) - (appPairCount.get(b.id) ?? 0),
          )

          tryAssignPair(sortedG1[0], sortedG2[0])
        }
      }
    }

    poolContexts.push({ poolCandidates, cohortMap, presentCohorts })
  }

  // ===========================================================================
  // PHASE 2: Peer Matching & Target Coverage (with pair deduplication)
  // ===========================================================================
  for (let round = 0; round < targetComparisons && remainingCapacity > 0; round++) {
    for (const { poolCandidates, cohortMap, presentCohorts } of poolContexts) {
      const sortedCandidates = [...poolCandidates].sort(
        (a, b) => (appPairCount.get(a.id) ?? 0) - (appPairCount.get(b.id) ?? 0),
      )

      for (const candA of sortedCandidates) {
        if (remainingCapacity <= 0) break
        if ((appPairCount.get(candA.id) ?? 0) >= targetComparisons) continue

        // Organize cohorts by distance from candA.cohort
        const cohortsByDist = new Map<number, GradeCohort[]>()
        for (const cohort of presentCohorts) {
          const dist = Math.abs(GRADE_RANK[candA.cohort] - GRADE_RANK[cohort])
          const list = cohortsByDist.get(dist) ?? []
          list.push(cohort)
          cohortsByDist.set(dist, list)
        }
        const sortedDistances = [...cohortsByDist.keys()].sort((a, b) => a - b)

        let paired = false

        // Search in increasing order of cohort distance
        for (const dist of sortedDistances) {
          const targetCohorts = cohortsByDist.get(dist) ?? []
          const potentialPartners: PairwiseCandidate[] = []

          for (const tc of targetCohorts) {
            const list = cohortMap.get(tc) ?? []
            for (const candB of list) {
              if (candB.id === candA.id) continue
              if (mode === 'top_up' && (appPairCount.get(candB.id) ?? 0) >= targetComparisons) {
                continue
              }
              potentialPartners.push(candB)
            }
          }

          if (potentialPartners.length === 0) continue

          potentialPartners.sort((b1, b2) => {
            // 1. Candidate pair uniqueness (prioritize candidate pairs never compared before)
            const key1 = pairKey(candA.id, b1.id)
            const key2 = pairKey(candA.id, b2.id)
            const times1 = candidatePairCounts.get(key1) ?? 0
            const times2 = candidatePairCounts.get(key2) ?? 0
            if (times1 !== times2) return times1 - times2

            // 2. Lowest comparison count on partner
            const count1 = appPairCount.get(b1.id) ?? 0
            const count2 = appPairCount.get(b2.id) ?? 0
            if (count1 !== count2) return count1 - count2

            return b1.id.localeCompare(b2.id)
          })

          for (const candB of potentialPartners) {
            if (tryAssignPair(candA, candB)) {
              paired = true
              break
            }
          }

          if (paired) break
        }

        // If in top-up mode and no under-covered partner was available, fallback to any partner in pool
        if (!paired && mode === 'top_up') {
          for (const dist of sortedDistances) {
            const targetCohorts = cohortsByDist.get(dist) ?? []
            const fallbackPartners: PairwiseCandidate[] = []

            for (const tc of targetCohorts) {
              const list = cohortMap.get(tc) ?? []
              for (const candB of list) {
                if (candB.id === candA.id) continue
                fallbackPartners.push(candB)
              }
            }

            if (fallbackPartners.length === 0) continue

            fallbackPartners.sort((b1, b2) => {
              const key1 = pairKey(candA.id, b1.id)
              const key2 = pairKey(candA.id, b2.id)
              const times1 = candidatePairCounts.get(key1) ?? 0
              const times2 = candidatePairCounts.get(key2) ?? 0
              if (times1 !== times2) return times1 - times2

              return (appPairCount.get(b1.id) ?? 0) - (appPairCount.get(b2.id) ?? 0)
            })

            for (const candB of fallbackPartners) {
              if (tryAssignPair(candA, candB)) {
                paired = true
                break
              }
            }

            if (paired) break
          }
        }
      }
    }
  }

  // Calculate final graph connectivity per pool (pools are ranked independently)
  const allComparisons = [
    ...existingPairs.map((p) => ({
      application_a_id: p.application_a_id,
      application_b_id: p.application_b_id,
    })),
    ...newPairs.map((p) => ({
      application_a_id: p.application_a_id,
      application_b_id: p.application_b_id,
    })),
  ]

  const pools = [...new Set(candidates.map((c) => c.pool))]
  let maxComponentsPerPool = 0
  const connectivityByPool: Record<string, ReturnType<typeof computeGraphConnectivity>> = {}

  for (const pool of pools) {
    const poolCandIds = candidates.filter((c) => c.pool === pool).map((c) => c.id)
    if (poolCandIds.length < 2) continue

    const poolCandIdSet = new Set(poolCandIds)
    const poolComparisons = allComparisons.filter(
      (p) => poolCandIdSet.has(p.application_a_id) && poolCandIdSet.has(p.application_b_id),
    )
    const poolConn = computeGraphConnectivity(poolCandIds, poolComparisons)
    connectivityByPool[pool] = poolConn
    maxComponentsPerPool = Math.max(maxComponentsPerPool, poolConn.components.length)
  }

  const lowCoverage = candidates
    .filter((c) => (appPairCount.get(c.id) ?? 0) < targetComparisons)
    .map((c) => c.id)

  const reviewerLoad: ReviewerLoadSummary[] = reviewers.map((r) => ({
    reviewerId: r.id,
    reviewerName: r.name,
    assignedCount: activeReviewerSet.has(r.id) ? (reviewerLoadMap.get(r.id) ?? 0) : 0,
  }))

  return {
    newPairs,
    reviewerLoad,
    summary: {
      totalCandidates: candidates.length,
      totalNewPairs: newPairs.length,
      connectedComponents: maxComponentsPerPool || (candidates.length > 0 ? 1 : 0),
      lowCoverageCandidates: lowCoverage,
      connectivityByPool,
      capacityExhausted: Number.isFinite(maxPerReviewer) && remainingCapacity <= 0,
    },
  }
}

/**
 * Plans safe pruning of surplus unsubmitted comparisons without touching submitted judgments.
 */
export function pruneUnsubmittedPlan(input: {
  comparisons: {
    id: string
    application_a_id: string
    application_b_id: string
    reviewer_id: string
    submitted_at: string | null
  }[]
  targetCoverage: number
}): { pruneIds: string[]; prunedCount: number } {
  const { comparisons, targetCoverage } = input

  // Count comparisons per candidate
  const candidateCoverage = new Map<string, number>()
  for (const c of comparisons) {
    candidateCoverage.set(c.application_a_id, (candidateCoverage.get(c.application_a_id) ?? 0) + 1)
    candidateCoverage.set(c.application_b_id, (candidateCoverage.get(c.application_b_id) ?? 0) + 1)
  }

  const pruneIds: string[] = []

  // Only consider open (unsubmitted) comparisons for pruning
  const openComparisons = comparisons.filter((c) => c.submitted_at === null)

  for (const c of openComparisons) {
    const covA = candidateCoverage.get(c.application_a_id) ?? 0
    const covB = candidateCoverage.get(c.application_b_id) ?? 0

    // Strict Invariant: Only prune if BOTH candidates have surplus coverage,
    // ensuring no candidate is ever dropped below targetCoverage.
    if (covA > targetCoverage && covB > targetCoverage) {
      pruneIds.push(c.id)
      candidateCoverage.set(c.application_a_id, covA - 1)
      candidateCoverage.set(c.application_b_id, covB - 1)
    }
  }

  return {
    pruneIds,
    prunedCount: pruneIds.length,
  }
}

/**
 * Reallocates a single reviewer's unsubmitted queue across target reviewers.
 */
export function reassignReviewerPlan(input: {
  fromReviewerId: string
  targetReviewerIds: string[]
  comparisons: {
    id: string
    reviewer_id: string
    application_a_id: string
    application_b_id: string
    submitted_at: string | null
  }[]
}): { reassignments: { id: string; from: string; to: string }[] } {
  const { fromReviewerId, targetReviewerIds, comparisons } = input

  if (targetReviewerIds.length === 0) {
    throw new Error('At least one target reviewer must be specified for reassignment.')
  }

  // Identify all pairs held by target reviewers to avoid collisions
  const heldPairs = new Set<string>()
  const targetLoads = new Map<string, number>(targetReviewerIds.map((id) => [id, 0]))

  for (const c of comparisons) {
    const [first, second] =
      c.application_a_id < c.application_b_id
        ? [c.application_a_id, c.application_b_id]
        : [c.application_b_id, c.application_a_id]
    heldPairs.add(`${c.reviewer_id}__${first}__${second}`)
    if (targetLoads.has(c.reviewer_id)) {
      targetLoads.set(c.reviewer_id, (targetLoads.get(c.reviewer_id) ?? 0) + 1)
    }
  }

  // Filter unsubmitted rows belonging to fromReviewerId
  const openRows = comparisons.filter(
    (c) => c.reviewer_id === fromReviewerId && c.submitted_at === null,
  )

  const reassignments: { id: string; from: string; to: string }[] = []

  for (const row of openRows) {
    const [first, second] =
      row.application_a_id < row.application_b_id
        ? [row.application_a_id, row.application_b_id]
        : [row.application_b_id, row.application_a_id]

    // O(R) linear scan to find target reviewer with lightest load who doesn't hold this pair
    let recipient: string | undefined
    let minLoad = Infinity
    for (const t of targetReviewerIds) {
      if (heldPairs.has(`${t}__${first}__${second}`)) continue
      const load = targetLoads.get(t) ?? 0
      if (load < minLoad) {
        minLoad = load
        recipient = t
      }
    }

    if (recipient) {
      heldPairs.add(`${recipient}__${first}__${second}`)
      targetLoads.set(recipient, (targetLoads.get(recipient) ?? 0) + 1)
      reassignments.push({
        id: row.id,
        from: fromReviewerId,
        to: recipient,
      })
    }
  }

  return { reassignments }
}
