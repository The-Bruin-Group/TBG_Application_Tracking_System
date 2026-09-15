import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  generatePairwisePlan,
  computeGraphConnectivity,
  type PairwiseCandidate,
  type PairwiseReviewer,
} from '../lib/pairwiseMatching.ts'

describe('generatePairwisePlan', () => {
  const sampleReviewers: PairwiseReviewer[] = [
    { id: 'rev-1', name: 'Alice' },
    { id: 'rev-2', name: 'Bob' },
    { id: 'rev-3', name: 'Charlie' },
    { id: 'rev-4', name: 'Diana' },
  ]

  describe('Graph Connectivity & Spanning Bridge Generation', () => {
    it('guarantees exactly 1 connected component in multi-cohort pools (eliminating cohort silos)', () => {
      // 4 Sophomores and 4 Juniors in sophomore_plus pool
      const candidates: PairwiseCandidate[] = [
        { id: 'soph-1', pool: 'sophomore_plus', cohort: 'sophomore' },
        { id: 'soph-2', pool: 'sophomore_plus', cohort: 'sophomore' },
        { id: 'soph-3', pool: 'sophomore_plus', cohort: 'sophomore' },
        { id: 'soph-4', pool: 'sophomore_plus', cohort: 'sophomore' },
        { id: 'jr-1', pool: 'sophomore_plus', cohort: 'junior' },
        { id: 'jr-2', pool: 'sophomore_plus', cohort: 'junior' },
        { id: 'jr-3', pool: 'sophomore_plus', cohort: 'junior' },
        { id: 'jr-4', pool: 'sophomore_plus', cohort: 'junior' },
      ]

      const plan = generatePairwisePlan({
        candidates,
        reviewers: sampleReviewers,
        targetComparisons: 2,
      })

      assert.ok(plan.newPairs.length > 0, 'Plan must generate pairs')

      // Check connectivity
      const connectivity = computeGraphConnectivity(
        candidates.map((c) => c.id),
        plan.newPairs,
      )

      assert.equal(
        connectivity.components.length,
        1,
        `Multi-cohort pool must be connected into 1 component for Bradley-Terry (found ${connectivity.components.length})`,
      )

      // Verify that bridge comparisons exist connecting sophomore and junior cohorts
      const bridgePairs = plan.newPairs.filter((p) => {
        const candA = candidates.find((c) => c.id === p.application_a_id)!
        const candB = candidates.find((c) => c.id === p.application_b_id)!
        return candA.cohort !== candB.cohort
      })

      assert.ok(
        bridgePairs.length >= 1,
        'Must contain at least one strategic inter-cohort bridge pair to link the cohorts',
      )
    })

    it('connects complex ladders: sophomore -> junior_transfer -> junior -> senior', () => {
      const candidates: PairwiseCandidate[] = [
        { id: 'soph-1', pool: 'sophomore_plus', cohort: 'sophomore' },
        { id: 'soph-2', pool: 'sophomore_plus', cohort: 'sophomore' },
        { id: 'jt-1', pool: 'sophomore_plus', cohort: 'junior_transfer' },
        { id: 'jt-2', pool: 'sophomore_plus', cohort: 'junior_transfer' },
        { id: 'jr-1', pool: 'sophomore_plus', cohort: 'junior' },
        { id: 'jr-2', pool: 'sophomore_plus', cohort: 'junior' },
        { id: 'sr-1', pool: 'sophomore_plus', cohort: 'senior' },
        { id: 'sr-2', pool: 'sophomore_plus', cohort: 'senior' },
      ]

      const plan = generatePairwisePlan({
        candidates,
        reviewers: sampleReviewers,
        targetComparisons: 3,
      })

      const connectivity = computeGraphConnectivity(
        candidates.map((c) => c.id),
        plan.newPairs,
      )

      assert.equal(
        connectivity.components.length,
        1,
        'All 4 grade cohorts in sophomore_plus must link into a single connected graph',
      )
    })

    it('never creates cross-pool pairs between freshman and sophomore_plus', () => {
      const candidates: PairwiseCandidate[] = [
        { id: 'fr-1', pool: 'freshman', cohort: 'freshman' },
        { id: 'fr-2', pool: 'freshman', cohort: 'freshman' },
        { id: 'fr-3', pool: 'freshman', cohort: 'freshman' },
        { id: 'soph-1', pool: 'sophomore_plus', cohort: 'sophomore' },
        { id: 'soph-2', pool: 'sophomore_plus', cohort: 'sophomore' },
        { id: 'jr-1', pool: 'sophomore_plus', cohort: 'junior' },
      ]

      const plan = generatePairwisePlan({
        candidates,
        reviewers: sampleReviewers,
        targetComparisons: 2,
      })

      for (const p of plan.newPairs) {
        const candA = candidates.find((c) => c.id === p.application_a_id)!
        const candB = candidates.find((c) => c.id === p.application_b_id)!
        assert.equal(
          candA.pool,
          candB.pool,
          `Candidates ${candA.id} (${candA.pool}) and ${candB.id} (${candB.pool}) must not be paired across pools`,
        )
      }
    })

    it('leaves a lone candidate in its pool unpaired rather than spending a judgment that cannot count', () => {
      const plan = generatePairwisePlan({
        candidates: [
          { id: 'fr-1', pool: 'freshman', cohort: 'freshman' },
          { id: 'soph-1', pool: 'sophomore_plus', cohort: 'sophomore' },
          { id: 'soph-2', pool: 'sophomore_plus', cohort: 'sophomore' },
        ],
        reviewers: sampleReviewers,
        targetComparisons: 2,
      })

      assert.ok(plan.newPairs.length > 0)
      assert.ok(plan.newPairs.every((p) => p.application_a_id !== 'fr-1' && p.application_b_id !== 'fr-1'))
    })

    it('pairs peers inside a cohort, crossing only to bridge cohorts together', () => {
      const candidates: PairwiseCandidate[] = [
        ...['f1', 'f2', 'f3', 'f4'].map((id) => ({ id, pool: 'freshman' as const, cohort: 'freshman' as const })),
        ...['s1', 's2', 's3', 's4'].map((id) => ({ id, pool: 'sophomore_plus' as const, cohort: 'sophomore' as const })),
        ...['j1', 'j2'].map((id) => ({ id, pool: 'sophomore_plus' as const, cohort: 'junior' as const })),
      ]

      const plan = generatePairwisePlan({ candidates, reviewers: sampleReviewers, targetComparisons: 2 })

      const cohortOf = new Map(candidates.map((c) => [c.id, c.cohort]))
      const crossCohort = plan.newPairs.filter(
        (p) => cohortOf.get(p.application_a_id) !== cohortOf.get(p.application_b_id),
      )
      // freshman holds one cohort (no bridge); sophomore_plus holds two (one bridge).
      assert.equal(crossCohort.length, 1, 'only the spanning bridge crosses cohorts')
      assert.ok(plan.newPairs.length > crossCohort.length * 3, 'the rest are within-cohort peers')
    })

    it('evaluates connectivity per pool so multi-pool cycles do not trigger false fragmentation warnings', () => {
      const candidates: PairwiseCandidate[] = [
        { id: 'fr-1', pool: 'freshman', cohort: 'freshman' },
        { id: 'fr-2', pool: 'freshman', cohort: 'freshman' },
        { id: 'fr-3', pool: 'freshman', cohort: 'freshman' },
        { id: 'soph-1', pool: 'sophomore_plus', cohort: 'sophomore' },
        { id: 'soph-2', pool: 'sophomore_plus', cohort: 'sophomore' },
        { id: 'jr-1', pool: 'sophomore_plus', cohort: 'junior' },
        { id: 'jr-2', pool: 'sophomore_plus', cohort: 'junior' },
      ]

      const plan = generatePairwisePlan({
        candidates,
        reviewers: sampleReviewers,
        targetComparisons: 2,
      })

      // Multi-pool cycles must not report > 1 components when each pool is fully connected internally
      assert.equal(
        plan.summary.connectedComponents,
        1,
        `summary.connectedComponents must be 1 (got ${plan.summary.connectedComponents}) to avoid false amber fragmentation warnings in UI`,
      )

      // Verify each individual pool is connected
      assert.equal(plan.summary.connectivityByPool?.freshman?.isConnected, true)
      assert.equal(plan.summary.connectivityByPool?.sophomore_plus?.isConnected, true)
    })
  })

  describe('Reviewer Filtering & Capacity Distribution', () => {
    it('strictly respects activeReviewerIds by excluding deselected reviewers', () => {
      const candidates: PairwiseCandidate[] = [
        { id: 'cand-1', pool: 'freshman', cohort: 'freshman' },
        { id: 'cand-2', pool: 'freshman', cohort: 'freshman' },
        { id: 'cand-3', pool: 'freshman', cohort: 'freshman' },
        { id: 'cand-4', pool: 'freshman', cohort: 'freshman' },
      ]

      // Exclude 'rev-3' and 'rev-4'
      const activeReviewerIds = ['rev-1', 'rev-2']

      const plan = generatePairwisePlan({
        candidates,
        reviewers: sampleReviewers,
        activeReviewerIds,
        targetComparisons: 2,
      })

      assert.ok(plan.newPairs.length > 0)
      for (const p of plan.newPairs) {
        assert.ok(
          activeReviewerIds.includes(p.reviewer_id),
          `Pair was assigned to excluded reviewer ${p.reviewer_id}`,
        )
      }

      // Check reviewer loads in plan
      assert.equal(plan.reviewerLoad.find((r) => r.reviewerId === 'rev-3')?.assignedCount ?? 0, 0)
      assert.equal(plan.reviewerLoad.find((r) => r.reviewerId === 'rev-4')?.assignedCount ?? 0, 0)
    })

    it('balances load across active reviewers within +/-1', () => {
      const candidates: PairwiseCandidate[] = [
        { id: 'c1', pool: 'freshman', cohort: 'freshman' },
        { id: 'c2', pool: 'freshman', cohort: 'freshman' },
        { id: 'c3', pool: 'freshman', cohort: 'freshman' },
        { id: 'c4', pool: 'freshman', cohort: 'freshman' },
        { id: 'c5', pool: 'freshman', cohort: 'freshman' },
        { id: 'c6', pool: 'freshman', cohort: 'freshman' },
      ]

      const plan = generatePairwisePlan({
        candidates,
        reviewers: sampleReviewers, // 4 reviewers
        targetComparisons: 2,
      })

      const counts = sampleReviewers.map(
        (r) => plan.newPairs.filter((p) => p.reviewer_id === r.id).length,
      )
      const min = Math.min(...counts)
      const max = Math.max(...counts)
      assert.ok(max - min <= 1, `Reviewer loads should be balanced within +/-1, got min ${min} max ${max}`)
    })
  })

  describe('Top-Up Mode', () => {
    it('only generates comparisons for candidates under target coverage', () => {
      const candidates: PairwiseCandidate[] = [
        { id: 'c-full-1', pool: 'freshman', cohort: 'freshman' },
        { id: 'c-full-2', pool: 'freshman', cohort: 'freshman' },
        { id: 'c-under-1', pool: 'freshman', cohort: 'freshman' },
        { id: 'c-under-2', pool: 'freshman', cohort: 'freshman' },
      ]

      // c-full-1 and c-full-2 already have 2 comparisons each
      const existingPairs = [
        { reviewer_id: 'rev-1', application_a_id: 'c-full-1', application_b_id: 'c-full-2' },
        { reviewer_id: 'rev-2', application_a_id: 'c-full-1', application_b_id: 'c-full-2' },
      ]

      const plan = generatePairwisePlan({
        candidates,
        existingPairs,
        reviewers: sampleReviewers,
        targetComparisons: 2,
        mode: 'top_up',
      })

      // Top-up should only create pairs involving c-under-1 and c-under-2
      for (const p of plan.newPairs) {
        const involvesUnder =
          p.application_a_id === 'c-under-1' ||
          p.application_a_id === 'c-under-2' ||
          p.application_b_id === 'c-under-1' ||
          p.application_b_id === 'c-under-2'
        assert.ok(involvesUnder, `Top up should involve under-covered candidates, got ${p.application_a_id} & ${p.application_b_id}`)
      }

      // Must not add another pair between c-full-1 and c-full-2
      const redundantPair = plan.newPairs.find(
        (p) =>
          (p.application_a_id === 'c-full-1' && p.application_b_id === 'c-full-2') ||
          (p.application_a_id === 'c-full-2' && p.application_b_id === 'c-full-1'),
      )
      assert.equal(redundantPair, undefined, 'Must not generate redundant pairs for already covered candidates')
    })
  })

  describe('Candidate Pair Deduplication & Pair Diversity', () => {
    it('prioritizes candidate pairs with 0 prior comparisons to prevent multi-edge clustering and peer starvation', () => {
      // 4 freshmen, target coverage 3.
      // Candidate pair deduplication should produce 6 unique pairs (each candidate paired with 3 distinct peers).
      const candidates: PairwiseCandidate[] = [
        { id: 'fr-1', pool: 'freshman', cohort: 'freshman' },
        { id: 'fr-2', pool: 'freshman', cohort: 'freshman' },
        { id: 'fr-3', pool: 'freshman', cohort: 'freshman' },
        { id: 'fr-4', pool: 'freshman', cohort: 'freshman' },
      ]

      const plan = generatePairwisePlan({
        candidates,
        reviewers: sampleReviewers,
        targetComparisons: 3,
      })

      assert.equal(plan.newPairs.length, 6, '4 candidates with 3 comparisons each = (4 * 3)/2 = 6 unique pairs')

      // Verify every pair is distinct (0 duplicate pairs across reviewers)
      const pairSet = new Set<string>()
      for (const p of plan.newPairs) {
        const key = p.application_a_id < p.application_b_id
          ? `${p.application_a_id}__${p.application_b_id}`
          : `${p.application_b_id}__${p.application_a_id}`
        assert.ok(!pairSet.has(key), `Pair ${key} was duplicated across reviewers!`)
        pairSet.add(key)
      }

      assert.equal(pairSet.size, 6, 'All 6 generated pairs should be distinct')
    })

    it('avoids duplicating candidate pairs when uncompared peers are available', () => {
      const candidates: PairwiseCandidate[] = [
        { id: 'c1', pool: 'freshman', cohort: 'freshman' },
        { id: 'c2', pool: 'freshman', cohort: 'freshman' },
        { id: 'c3', pool: 'freshman', cohort: 'freshman' },
        { id: 'c4', pool: 'freshman', cohort: 'freshman' },
      ]

      // c1 and c2 already have an existing comparison
      const existingPairs = [
        { reviewer_id: 'rev-1', application_a_id: 'c1', application_b_id: 'c2' },
      ]

      const plan = generatePairwisePlan({
        candidates,
        existingPairs,
        reviewers: sampleReviewers,
        targetComparisons: 2,
      })

      // Neither c1 nor c2 should be paired with each other again in newPairs
      const duplicate = plan.newPairs.find(
        (p) =>
          (p.application_a_id === 'c1' && p.application_b_id === 'c2') ||
          (p.application_a_id === 'c2' && p.application_b_id === 'c1'),
      )
      assert.equal(duplicate, undefined, 'Must not duplicate c1-c2 comparison when uncompared peers (c3, c4) exist')
    })
  })
})
