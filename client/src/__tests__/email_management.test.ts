import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { partitionByDecision } from '../lib/decisionExport.ts'
import {
  advancingTemplateType,
  correctionNotice,
  defaultRecipientIds,
  exceedsDailyCap,
  filterRecipients,
  sendSummary,
  toldLabel,
} from '../lib/emailRecipients.ts'
import type { DeliberationCandidate } from '../api/deliberation.ts'

// Tests the rules the Email page sends by. Splitting a roster into advancing /
// rejected / undecided is partitionByDecision, covered in decision_export.test.

function candidate(
  { notified_at = null, ...overrides }: Partial<DeliberationCandidate['application']> & {
    full_name: string
    notified_at?: string | null
  },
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
      ...overrides,
    } as DeliberationCandidate['application'],
    notified_at,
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
      notified_at: '2026-10-01T00:00:00Z',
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
      notified_at: '2026-10-01T00:00:00Z',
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

describe('corrected decisions', () => {
  it('says what someone was told, in the round\'s own words', () => {
    assert.equal(toldLabel('rejected', 'application'), 'Told not selected')
    assert.equal(toldLabel('advancing', 'coffee_chat'), 'Told advancing')
    assert.equal(toldLabel('advancing', 'final_round'), 'Told accepted')
  })

  it('warns only when an email contradicts an earlier one', () => {
    assert.equal(correctionNotice(0), null)
    assert.match(correctionNotice(1)!, /^1 candidate was already emailed a different decision/)
    assert.match(correctionNotice(2)!, /^2 candidates were/)
  })
})

describe('exceedsDailyCap', () => {
  it('warns above 100 recipients, not at 100', () => {
    assert.equal(exceedsDailyCap(100), false)
    assert.equal(exceedsDailyCap(101), true)
  })
})

describe('sendSummary', () => {
  const nothing = { sent: 0, errors: 0, unrecorded: 0, already_notified: 0, no_email: 0, changed: 0 }

  it('says only what happened, each skip with its own reason', () => {
    assert.deepEqual(sendSummary({ ...nothing, sent: 1 }), ['1 email sent.'])
    assert.deepEqual(sendSummary({ ...nothing, sent: 2, errors: 1, already_notified: 3, changed: 1 }), [
      '2 emails sent.',
      '1 email failed to send. Those candidates are still ready to send to.',
      '3 skipped: already emailed for this round.',
      '1 skipped: they withdrew or their decision changed.',
    ])
  })

  it('warns against sending again when the record failed', () => {
    assert.match(sendSummary({ ...nothing, sent: 2, unrecorded: 2 })[1], /Don't send to those candidates again/)
  })
})
