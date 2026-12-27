import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { defaultReviewerIds, forecastCoverage, selectionChanges, signupOpen } from '../lib/roundSignups'
import { computeRebalance } from '../lib/pairwiseRebalance'

describe('round sign-ups', () => {
  it('open for rounds ahead and the current one in setup, matching the Worker', () => {
    const at = (current_stage: any, current_phase: any) => ({ current_stage, current_phase })
    assert.equal(signupOpen(at('application', 'setup'), 'application'), true)
    assert.equal(signupOpen(at('application', 'grading'), 'application'), false)
    assert.equal(signupOpen(at('application', 'grading'), 'coffee_chat'), true)
    assert.equal(signupOpen(at('coffee_chat', 'setup'), 'application'), false)
    assert.equal(signupOpen(at('decision', 'setup'), 'final_round'), false)
    assert.deepEqual(
      ['setup', 'grading', 'deliberation', 'closed'].map((p) => signupOpen(at('group_showcase', p), 'final_round')),
      [true, true, false, false],
    )
  })

  it('the generator starts from the sign-ups, dropping anyone no longer active', () => {
    assert.deepEqual(defaultReviewerIds(['a', 'b', 'c'], ['c', 'a', 'gone']), ['a', 'c'])
  })

  it('falls back to everyone when nobody has signed up', () => {
    assert.deepEqual(defaultReviewerIds(['a', 'b'], []), ['a', 'b'])
    assert.deepEqual(defaultReviewerIds(['a', 'b'], ['gone']), ['a', 'b'])
  })

  it('selectionChanges ignores order', () => {
    assert.deepEqual(selectionChanges(['a', 'b'], ['b', 'a']), { added: [], removed: [] })
    assert.deepEqual(selectionChanges(['a', 'b'], ['b', 'c']), { added: ['c'], removed: ['a'] })
  })

  it('forecasts coverage from headcounts, and how many more are needed', () => {
    // 360 applicants at 8 each is 1,440 comparisons: 18 reviewers at 80.
    assert.equal(forecastCoverage(360, 18).coverage, 8)
    const short = forecastCoverage(360, 15)
    assert.equal(short.blocked, true)
    assert.equal(short.extraReviewersNeeded, 3)
    assert.equal(forecastCoverage(360, 60).coverage, 12)
  })

  it('rebalancing without someone hands over all their open work and none of their submitted', () => {
    const row = (id: string, reviewer_id: string, n: number, submitted_at: string | null = null) => ({
      id, reviewer_id, application_a_id: `a${n}`, application_b_id: `b${n}`, submitted_at,
    })
    const rows = [row('1', 'out', 1), row('2', 'out', 2), row('3', 'out', 3, '2027-01-01'), row('4', 'x', 4), row('5', 'y', 5)]
    const { reassignments } = computeRebalance(rows, ['x', 'y'])
    assert.deepEqual(reassignments.map((r) => r.id).sort(), ['1', '2'])
    assert.ok(reassignments.every((r) => r.from === 'out' && r.to !== 'out'))
  })
})
