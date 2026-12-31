import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { columnsFor, inTab, outcomeIn, type RosterTab } from '../lib/rosterView.ts'
import { COHORT_STAGES, type ApplicationStatus, type Stage } from '../types/index.ts'

const keys = (isAdmin: boolean, tab: RosterTab) => columnsFor(isAdmin, tab).map((c) => c.key)
const at = (stage: Stage, status: ApplicationStatus = 'in_progress') => ({ stage, status })

describe('what the Applicants page shows', () => {
  it('never shows members a decision or a score', () => {
    for (const tab of COHORT_STAGES) {
      assert.deepEqual(keys(false, tab), ['applicant', 'major', 'year', ...(tab === 'application' ? ['referrals'] : [])])
    }
  })

  it('has no score where the rounds are mixed, and names the round where they can be', () => {
    assert.ok(!keys(true, 'all').includes('score'))
    assert.ok(keys(true, 'decision').includes('scoredIn'))
  })

  it('adds the people who moved on without dropping anyone', () => {
    const withdrawn = at('coffee_chat', 'withdrawn')
    const later = at('decision', 'accepted')
    assert.equal(inTab(withdrawn, 'coffee_chat', 'here'), true)
    assert.equal(inTab(withdrawn, 'coffee_chat', 'later'), true)
    assert.equal(inTab(later, 'coffee_chat', 'here'), false)
    assert.equal(inTab(later, 'coffee_chat', 'later'), true)
    assert.equal(inTab(at('application'), 'coffee_chat', 'later'), false)
  })

  it('matches the admin home\'s count of who reached a round, which leaves out withdrawals', () => {
    assert.equal(inTab(at('coffee_chat', 'withdrawn'), 'coffee_chat', 'reached'), false)
    assert.equal(inTab(at('coffee_chat', 'rejected'), 'coffee_chat', 'reached'), true)
  })

  it('says what happened in the round on screen, not since', () => {
    assert.equal(outcomeIn(at('decision', 'rejected'), 'coffee_chat'), 'advanced')
    assert.equal(outcomeIn(at('decision', 'rejected'), 'decision'), 'rejected')
    assert.equal(outcomeIn(at('decision', 'rejected'), 'all'), 'rejected')
    assert.equal(outcomeIn(at('coffee_chat'), 'coffee_chat'), null)
    // The showcase accepts or rejects, and both move people to Decision.
    assert.equal(outcomeIn(at('decision', 'accepted'), 'group_showcase'), 'accepted')
    assert.equal(outcomeIn(at('decision', 'rejected'), 'group_showcase'), 'rejected')
    assert.equal(outcomeIn(at('decision'), 'group_showcase'), null)
  })
})
