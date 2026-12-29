import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { ApplicantPool, GradeCohort } from '../types/index.ts'
import {
  COVERAGE_MAX,
  COVERAGE_MIN,
  REVIEWER_COMPARISON_CAP,
  generatePairwisePlan,
  pairsToReachCoverage,
  planCoverage,
  type PairwiseCandidate,
  type PairwiseReviewer,
} from '../lib/pairwiseMatching.ts'

/**
 * #164: a hard cap of 80 comparisons per reviewer, and coverage per candidate
 * decided by the reviewers' room under it — between 8 and 12, blocked below 8.
 */

/** A recruiting-sized round: mostly freshmen, the rest in sophomore_plus. */
function round(n: number): PairwiseCandidate[] {
  const cohorts: [ApplicantPool, GradeCohort][] = [
    ['freshman', 'freshman'],
    ['freshman', 'freshman'],
    ['freshman', 'freshman'],
    ['sophomore_plus', 'sophomore'],
    ['sophomore_plus', 'junior'],
  ]
  return Array.from({ length: n }, (_, i) => {
    const [pool, cohort] = cohorts[i % cohorts.length]
    return { id: `app-${String(i).padStart(4, '0')}`, pool, cohort }
  })
}
const reviewers = (n: number): PairwiseReviewer[] =>
  Array.from({ length: n }, (_, i) => ({ id: `rev-${String(i).padStart(2, '0')}` }))
const fresh = (n: number) => reviewers(n).map((r) => ({ id: r.id, assigned: 0 }))

function coverageOf(candidates: PairwiseCandidate[], pairs: { application_a_id: string; application_b_id: string }[]) {
  const counts = new Map(candidates.map((c) => [c.id, 0]))
  for (const p of pairs) {
    counts.set(p.application_a_id, (counts.get(p.application_a_id) ?? 0) + 1)
    counts.set(p.application_b_id, (counts.get(p.application_b_id) ?? 0) + 1)
  }
  return [...counts.values()]
}

describe('planCoverage', () => {
  it('needs half the pool shortfall per pool, rounded up', () => {
    const cands = round(5) // 3 freshman + 2 sophomore_plus
    assert.equal(pairsToReachCoverage(cands, new Map(), 3), Math.ceil(9 / 2) + Math.ceil(6 / 2))
  })

  it('gives the most coverage that fits, at recruiting scale', () => {
    // 360 candidates, 22 reviewers: 1,760 slots. 10 each needs 1,800; 9 needs 1,620.
    const plan = planCoverage({ candidates: round(360), currentCoverage: new Map(), reviewerLoads: fresh(22) })
    assert.equal(plan.coverage, 9)
    assert.equal(plan.capacity, 22 * REVIEWER_COMPARISON_CAP)
    assert.equal(plan.blocked, false)
  })

  it('never plans above the maximum, however many reviewers there are', () => {
    const plan = planCoverage({ candidates: round(340), currentCoverage: new Map(), reviewerLoads: fresh(60) })
    assert.equal(plan.coverage, COVERAGE_MAX)
  })

  it('blocks below the minimum and says how many reviewers would unblock it', () => {
    // 360 × 8 / 2 = 1,440 needed; 15 reviewers carry 1,200 — 240 short, 3 reviewers.
    const plan = planCoverage({ candidates: round(360), currentCoverage: new Map(), reviewerLoads: fresh(15) })
    assert.equal(plan.blocked, true)
    assert.equal(plan.coverage, null)
    assert.equal(plan.pairsNeeded, 1440)
    assert.equal(plan.extraReviewersNeeded, 3)
    const unblocked = planCoverage({ candidates: round(360), currentCoverage: new Map(), reviewerLoads: fresh(18) })
    assert.equal(unblocked.coverage, COVERAGE_MIN)
  })

  it('counts what reviewers already hold against their room', () => {
    const loads = fresh(22).map((r) => ({ ...r, assigned: 40 }))
    const plan = planCoverage({ candidates: round(360), currentCoverage: new Map(), reviewerLoads: loads })
    assert.equal(plan.capacity, 22 * 40)
    assert.equal(plan.blocked, true)
  })

  it('keeps the same goal when one reviewer’s work moves to another', () => {
    const candidates = round(31)
    const currentCoverage = new Map(candidates.map((c) => [c.id, 10]))
    const goal = (assigned: number[]) =>
      planCoverage({ candidates, currentCoverage, reviewerLoads: assigned.map((n, i) => ({ id: `r${i}`, assigned: n })) }).coverage
    // 155 of a team limit of 160 either way: moving work makes no new room.
    assert.equal(goal([78, 77]), goal([5, 150]))
  })

  it('counts coverage candidates already have, so a top-up only plans the gap', () => {
    const cands = round(360)
    const half = new Map(cands.map((c) => [c.id, 5]))
    const plan = planCoverage({ candidates: cands, currentCoverage: half, reviewerLoads: fresh(15) })
    // 15 reviewers could never carry 8 from zero, but 3 more each on top of 5 is 540.
    assert.equal(plan.blocked, false)
    assert.ok((plan.coverage ?? 0) >= COVERAGE_MIN)
  })
})

describe('generatePairwisePlan with maxPerReviewer', () => {
  it('holds every reviewer to the cap and covers every candidate evenly at recruiting scale', () => {
    const cands = round(360)
    const revs = reviewers(22)
    const plan = generatePairwisePlan({
      candidates: cands,
      reviewers: revs,
      targetComparisons: 9,
      maxPerReviewer: REVIEWER_COMPARISON_CAP,
    })
    const maxLoad = Math.max(...plan.reviewerLoad.map((r) => r.assignedCount))
    assert.ok(maxLoad <= REVIEWER_COMPARISON_CAP, `a reviewer got ${maxLoad}`)

    const coverage = coverageOf(cands, plan.newPairs)
    assert.ok(Math.min(...coverage) >= 9, `lowest coverage ${Math.min(...coverage)}`)
    assert.ok(Math.max(...coverage) - Math.min(...coverage) <= 1, 'coverage is even, within one')
    assert.deepEqual(plan.summary.lowCoverageCandidates, [])
  })

  it('stops when every reviewer is full, leaves the shortfall even, and says so', () => {
    const cands = round(100)
    const revs = reviewers(4) // 320 slots; 10 each would need 500
    const plan = generatePairwisePlan({
      candidates: cands,
      reviewers: revs,
      targetComparisons: 10,
      maxPerReviewer: REVIEWER_COMPARISON_CAP,
    })
    assert.equal(plan.newPairs.length, 4 * REVIEWER_COMPARISON_CAP)
    assert.equal(plan.summary.capacityExhausted, true)
    assert.ok(plan.summary.lowCoverageCandidates.length > 0, 'the shortfall is reported, not hidden')
    const coverage = coverageOf(cands, plan.newPairs)
    // Filled round by round, so running out costs everyone about the same.
    assert.ok(Math.max(...coverage) - Math.min(...coverage) <= 2, `spread ${Math.min(...coverage)}–${Math.max(...coverage)}`)
  })

  it('counts existing comparisons toward the cap', () => {
    const cands = round(40)
    const revs = reviewers(2)
    const existingPairs = Array.from({ length: REVIEWER_COMPARISON_CAP }, (_, i) => ({
      reviewer_id: 'rev-00',
      application_a_id: `old-a-${i}`,
      application_b_id: `old-b-${i}`,
    }))
    const plan = generatePairwisePlan({
      candidates: cands,
      reviewers: revs,
      existingPairs,
      targetComparisons: 4,
      maxPerReviewer: REVIEWER_COMPARISON_CAP,
    })
    assert.equal(plan.newPairs.filter((p) => p.reviewer_id === 'rev-00').length, 0, 'a full reviewer gets nothing new')
  })

  it('without a cap, plans as it always has', () => {
    const cands = round(100)
    const plan = generatePairwisePlan({ candidates: cands, reviewers: reviewers(4), targetComparisons: 10 })
    assert.equal(plan.summary.capacityExhausted, false)
    assert.ok(plan.newPairs.length >= 500)
  })
})
