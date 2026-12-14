import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { partitionByDecision } from '../lib/decisionExport.ts'
import {
  advancingTemplateType,
  defaultRecipientIds,
  exceedsDailyCap,
  filterRecipients,
} from '../lib/emailRecipients.ts'
import type { DeliberationCandidate } from '../api/deliberation.ts'

// Tests the rules the Email page sends by. Splitting a roster into advancing /
// rejected / undecided is partitionByDecision, covered in decision_export.test.

function candidate(
  overrides: Partial<DeliberationCandidate['application']> & { full_name: string },
): DeliberationCandidate {
  return {
    application: {
      id: overrides.full_name,
      applicant_id: overrides.full_name,
      email: `${overrides.full_name.split(' ')[0].toLowerCase()}@ucla.edu`,
      grad_year: 2028,
      major: 'Economics',
      status: 'in_progress',
      stage: 'application',
      decision_notified_at: null,
      ...overrides,
    } as DeliberationCandidate['application'],
    meanScore: null,
    lowScore: null,
    highScore: null,
    reviewsCount: 0,
  }
}

const sorted = (ids: Set<string>) => [...ids].sort()

describe('defaultRecipientIds', () => {
  const roster = [
    candidate({ full_name: 'Ana Advancing', stage: 'coffee_chat' }),
    candidate({ full_name: 'Raj Rejected', status: 'rejected' }),
    candidate({ full_name: 'Uma Undecided' }),
    candidate({
      full_name: 'Nia Notified',
      status: 'rejected',
      decision_notified_at: '2026-10-01T00:00:00Z',
    }),
  ]

  it('ticks everyone decided and nobody undecided', () => {
    const ids = defaultRecipientIds(partitionByDecision(roster, 'application'), false)
    assert.deepEqual(sorted(ids), ['Ana Advancing', 'Nia Notified', 'Raj Rejected'])
  })

  it('leaves already-notified candidates unticked when excluding them', () => {
    const ids = defaultRecipientIds(partitionByDecision(roster, 'application'), true)
    assert.deepEqual(sorted(ids), ['Ana Advancing', 'Raj Rejected'])
  })

  it('does not tick undecided candidates in the final round', () => {
    // Final-round candidates stay at group_showcase, so the page's old
    // `stage !== current_stage` test read every one of them as decided.
    const finalRoster = [
      candidate({ full_name: 'Fay Pending', stage: 'group_showcase' }),
      candidate({ full_name: 'Ace Accepted', stage: 'group_showcase', status: 'accepted' }),
    ]
    const ids = defaultRecipientIds(partitionByDecision(finalRoster, 'final_round'), false)
    assert.deepEqual(sorted(ids), ['Ace Accepted'])
  })
})

describe('filterRecipients', () => {
  const pool = [
    candidate({ full_name: 'Chen Wei', major: 'Business Economics' }),
    candidate({
      full_name: 'Dana Park',
      major: 'Statistics',
      decision_notified_at: '2026-10-01T00:00:00Z',
    }),
  ]
  const names = (list: DeliberationCandidate[]) => list.map((c) => c.application.full_name)

  it('drops already-notified candidates only when asked', () => {
    assert.deepEqual(names(filterRecipients(pool, true, '')), ['Chen Wei'])
    assert.deepEqual(names(filterRecipients(pool, false, '')), ['Chen Wei', 'Dana Park'])
  })

  it('searches name, email and major, ignoring case and padding', () => {
    assert.deepEqual(names(filterRecipients(pool, false, '  CHEN ')), ['Chen Wei'])
    assert.deepEqual(names(filterRecipients(pool, false, 'dana@')), ['Dana Park'])
    assert.deepEqual(names(filterRecipients(pool, false, 'statis')), ['Dana Park'])
  })

  it('does not crash on a candidate with no major', () => {
    const noMajor = [candidate({ full_name: 'Eli Lee', major: null as unknown as string })]
    assert.deepEqual(filterRecipients(noMajor, false, 'econ'), [])
  })
})

describe('advancingTemplateType', () => {
  it('sends each round the next round’s invite, and acceptance from the showcase on', () => {
    assert.equal(advancingTemplateType('application'), 'coffee_chat')
    assert.equal(advancingTemplateType('coffee_chat'), 'group_showcase')
    assert.equal(advancingTemplateType('group_showcase'), 'accepted')
    assert.equal(advancingTemplateType('final_round'), 'accepted')
    assert.equal(advancingTemplateType('decision'), 'accepted')
  })
})

describe('exceedsDailyCap', () => {
  it('warns above 100 recipients, not at 100', () => {
    assert.equal(exceedsDailyCap(100), false)
    assert.equal(exceedsDailyCap(101), true)
  })
})
