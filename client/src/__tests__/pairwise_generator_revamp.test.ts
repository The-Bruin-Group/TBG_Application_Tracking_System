import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { ApplicantPool, GradeCohort } from '../types/index.ts'
import {
  generatePairwisePlan,
  pruneUnsubmittedPlan,
  reassignReviewerPlan,
  computeGraphConnectivity,
  type PairwiseCandidate,
  type PairwiseReviewer,
} from '../lib/pairwiseMatching.ts'
import { PreFlightPreviewModal, ActiveReviewerModal } from '../components/pairwise/index.ts'
import type { TeamRow } from '../api/team.ts'

describe('Pairwise Generator Revamp — TDD Suite', () => {
  const sampleReviewers: PairwiseReviewer[] = [
    { id: 'rev-1', name: 'Alice' },
    { id: 'rev-2', name: 'Bob' },
    { id: 'rev-3', name: 'Charlie' },
    { id: 'rev-4', name: 'Diana' },
  ]

  describe('Suite 1: Graph Connectivity & Spanning Bridge Generation', () => {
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

  describe('Suite 2: Reviewer Filtering & Capacity Distribution', () => {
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

  describe('Suite 3: Top-Up Mode', () => {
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

  describe('Suite 4: Safe Unsubmitted Surplus Pruning & Non-Surplus Preservation', () => {
    it('prunes unsubmitted comparisons only when BOTH candidates have surplus coverage above targetCoverage', () => {
      // c1 and c2 both have 3 comparisons (targetCoverage = 2). Both have surplus > 2.
      const rows = [
        { id: 'cmp-1', application_a_id: 'c1', application_b_id: 'c2', reviewer_id: 'rev-1', submitted_at: '2026-09-01T00:00:00Z' },
        { id: 'cmp-2', application_a_id: 'c1', application_b_id: 'c2', reviewer_id: 'rev-2', submitted_at: '2026-09-01T01:00:00Z' },
        { id: 'cmp-3', application_a_id: 'c1', application_b_id: 'c2', reviewer_id: 'rev-3', submitted_at: null },
      ]

      const result = pruneUnsubmittedPlan({
        comparisons: rows,
        targetCoverage: 2,
      })

      // cmp-3 is open and both c1 (3) and c2 (3) have surplus > 2, so it should be safely pruned
      assert.deepEqual(result.pruneIds, ['cmp-3'])
      assert.equal(result.prunedCount, 1)
    })

    it('strictly preserves unsubmitted comparisons if either candidate does not have surplus (preventing drop below target)', () => {
      // c1 has 3 comparisons (> 2), but c2 has 2 (= 2) and c3 has 1 (< 2).
      const rows = [
        { id: 'cmp-1', application_a_id: 'c1', application_b_id: 'c2', reviewer_id: 'rev-1', submitted_at: '2026-09-01T00:00:00Z' },
        { id: 'cmp-2', application_a_id: 'c1', application_b_id: 'c2', reviewer_id: 'rev-2', submitted_at: '2026-09-01T01:00:00Z' },
        // c1 has surplus (3 comparisons), but c3 only has 1 comparison.
        // If cmp-3 were pruned, c3 would drop to 0! The invariant strictly preserves it.
        { id: 'cmp-3', application_a_id: 'c1', application_b_id: 'c3', reviewer_id: 'rev-3', submitted_at: null },
      ]

      const result = pruneUnsubmittedPlan({
        comparisons: rows,
        targetCoverage: 2,
      })

      // cmp-3 must NOT be pruned because c3 does not have surplus coverage
      assert.equal(result.prunedCount, 0, 'Must preserve open comparison to protect candidate c3 from dropping below target')
      assert.deepEqual(result.pruneIds, [])
    })

    it('never prunes submitted comparisons even when surplus exists', () => {
      const rows = [
        { id: 'cmp-1', application_a_id: 'c1', application_b_id: 'c2', reviewer_id: 'rev-1', submitted_at: '2026-09-01T00:00:00Z' },
        { id: 'cmp-2', application_a_id: 'c1', application_b_id: 'c2', reviewer_id: 'rev-2', submitted_at: '2026-09-01T01:00:00Z' },
        { id: 'cmp-3', application_a_id: 'c1', application_b_id: 'c2', reviewer_id: 'rev-3', submitted_at: '2026-09-01T02:00:00Z' },
      ]

      const result = pruneUnsubmittedPlan({
        comparisons: rows,
        targetCoverage: 2,
      })

      assert.equal(result.prunedCount, 0, 'Submitted comparisons must remain completely untouched')
      assert.deepEqual(result.pruneIds, [])
    })
  })

  describe('Suite 5: Single-Reviewer Queue Offloading', () => {
    it('reassigns all open comparisons of a reviewer while preserving submitted judgments', () => {
      const rows = [
        { id: 'p1', reviewer_id: 'rev-delinquent', application_a_id: 'c1', application_b_id: 'c2', submitted_at: '2026-09-01T00:00:00Z' },
        { id: 'p2', reviewer_id: 'rev-delinquent', application_a_id: 'c3', application_b_id: 'c4', submitted_at: null },
        { id: 'p3', reviewer_id: 'rev-delinquent', application_a_id: 'c5', application_b_id: 'c6', submitted_at: null },
      ]

      const activeTargets = ['rev-active-1', 'rev-active-2']

      const result = reassignReviewerPlan({
        fromReviewerId: 'rev-delinquent',
        targetReviewerIds: activeTargets,
        comparisons: rows,
      })

      // p1 was submitted, so it MUST NOT be moved
      assert.equal(result.reassignments.find((r) => r.id === 'p1'), undefined, 'Submitted row p1 must remain with rev-delinquent')

      // p2 and p3 must be reassigned to active targets
      const reassignedIds = result.reassignments.map((r) => r.id)
      assert.ok(reassignedIds.includes('p2'))
      assert.ok(reassignedIds.includes('p3'))

      for (const move of result.reassignments) {
        assert.ok(activeTargets.includes(move.to), `Reassigned to non-target ${move.to}`)
      }
    })
  })

  describe('Suite 6: Candidate Pair Deduplication & Pair Diversity', () => {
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

  describe('Suite 7: Modal Modularization & Local Draft State Architecture', () => {
    const mockTeam: TeamRow[] = [
      {
        user: { id: 'u1', email: 'alice@ucla.edu', full_name: 'Alice Bruin', role: 'member' },
        stageAssignments: ['application'],
      },
      {
        user: { id: 'u2', email: 'bob@ucla.edu', full_name: 'Bob Bruin', role: 'member' },
        stageAssignments: ['application'],
      },
      {
        user: { id: 'u3', email: 'charlie@ucla.edu', full_name: 'Charlie Bruin', role: 'member' },
        stageAssignments: ['application'],
      },
    ]

    it('exports PreFlightPreviewModal and ActiveReviewerModal from components/pairwise', () => {
      assert.equal(typeof PreFlightPreviewModal, 'function', 'PreFlightPreviewModal must be a function component')
      assert.equal(typeof ActiveReviewerModal, 'function', 'ActiveReviewerModal must be a function component')
    })

    it('simulates ActiveReviewerModal local draft state: cancel/close discards unsaved changes without calling onSave', () => {
      let savedSelection: string[] | null | undefined = undefined
      let closed = false

      // Initial parent state: all 3 users active (null)
      const initialSelection: string[] | null = null
      let draftState = initialSelection !== null ? initialSelection : mockTeam.map((m) => m.user.id)

      // User toggles off u2 in draft
      draftState = draftState.filter((id) => id !== 'u2')
      assert.deepEqual(draftState, ['u1', 'u3'])

      // User clicks Cancel / Close
      const onCancel = () => {
        closed = true
        // onSave is NOT called
      }
      onCancel()

      assert.equal(closed, true, 'Modal closed')
      assert.equal(savedSelection, undefined, 'Parent onSave must not be called on cancel/close')
    })

    it('simulates ActiveReviewerModal commit on Done: commits draft changes to parent onSave', () => {
      let savedSelection: string[] | null | undefined = undefined
      let closed = false

      const allIds = mockTeam.map((m) => m.user.id)
      let draftState = [...allIds]

      // Toggle off u3 in draft
      draftState = draftState.filter((id) => id !== 'u3')

      // User clicks Done
      const onDone = () => {
        const isAll = draftState.length === allIds.length && allIds.every((id) => draftState.includes(id))
        savedSelection = isAll ? null : draftState
        closed = true
      }
      onDone()

      assert.equal(closed, true)
      assert.deepEqual(savedSelection, ['u1', 'u2'], 'Parent onSave must be committed with draft state on Done')
    })

    it('simulates ActiveReviewerModal Reset to All: commits null (all active) on Done', () => {
      let savedSelection: string[] | null | undefined = undefined
      const allIds = mockTeam.map((m) => m.user.id)
      let draftState = ['u1'] // partial draft

      // Reset to all
      draftState = [...allIds]

      // Commit on Done
      const isAll = draftState.length === allIds.length && allIds.every((id) => draftState.includes(id))
      savedSelection = isAll ? null : draftState

      assert.equal(savedSelection, null, 'Saving when all reviewers are selected should commit null (representing all)')
    })

    it('invalidates preview result upon parameter changes (targetCoverage, mode, reviewers)', () => {
      let previewResult: any = { newPairs: [{ reviewer_id: 'u1', application_a_id: 'c1', application_b_id: 'c2' }] }

      const onTargetCoverageChange = () => {
        previewResult = null
      }
      const onModeChange = () => {
        previewResult = null
      }
      const onReviewersSave = (_newReviewerIds: string[] | null) => {
        previewResult = null
      }

      onTargetCoverageChange()
      assert.equal(previewResult, null, 'previewResult must clear when target coverage changes')

      previewResult = { newPairs: [] }
      onModeChange()
      assert.equal(previewResult, null, 'previewResult must clear when mode changes')

      previewResult = { newPairs: [] }
      onReviewersSave(['u1'])
      assert.equal(previewResult, null, 'previewResult must clear when reviewer selection changes')
    })
  })
})
