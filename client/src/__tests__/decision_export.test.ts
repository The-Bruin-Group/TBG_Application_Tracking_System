import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { buildDecisionCsvRows, partitionByDecision } from '../lib/decisionExport.ts'
import type { DeliberationCandidate } from '../api/deliberation.ts'

function candidate(
  overrides: Partial<DeliberationCandidate['application']> & { full_name: string },
  scores: Partial<Omit<DeliberationCandidate, 'application'>> = {},
): DeliberationCandidate {
  return {
    application: {
      id: overrides.full_name,
      applicant_id: overrides.full_name,
      email: `${overrides.full_name.split(' ')[0].toLowerCase()}@ucla.edu`,
      grad_year: 2028,
      major: 'Economics',
      gpa: 3.8,
      status: 'in_progress',
      stage: 'application',
      ...overrides,
    } as DeliberationCandidate['application'],
    meanScore: null,
    lowScore: null,
    highScore: null,
    reviewsCount: 0,
    ...scores,
  }
}

const names = (list: DeliberationCandidate[]) => list.map((c) => c.application.full_name)

describe('partitionByDecision', () => {
  it('splits a roster into advancing, rejected and undecided', () => {
    const groups = partitionByDecision(
      [
        // Advanced the real way: moved on to the next round, status reset.
        candidate({ full_name: 'Alice Adams', stage: 'coffee_chat' }),
        candidate({ full_name: 'Bob Baker', status: 'rejected' }),
        candidate({ full_name: 'Charlie Brown' }),
        candidate({ full_name: 'Dana Diaz', status: 'accepted' }),
      ],
      'application',
    )

    assert.deepEqual(names(groups.advancing), ['Alice Adams', 'Dana Diaz'])
    assert.deepEqual(names(groups.rejected), ['Bob Baker'])
    assert.deepEqual(names(groups.undecided), ['Charlie Brown'])
  })

  it('counts a candidate whose stage is later in the cohort order as advancing', () => {
    const groups = partitionByDecision(
      [candidate({ full_name: 'Eve Evans', stage: 'coffee_chat' })],
      'application',
    )
    assert.deepEqual(names(groups.advancing), ['Eve Evans'])
    assert.equal(groups.undecided.length, 0)
  })

  it('keeps candidates undecided when the caller passes the raw final_round stage', () => {
    // final_round collapses into the group_showcase cohort gate, so the roster
    // holds group_showcase rows. Comparing stages for inequality used to mark
    // every one of them advancing and leave Undecided permanently empty.
    const groups = partitionByDecision(
      [
        candidate({ full_name: 'Finn Foster', stage: 'group_showcase' }),
        candidate({ full_name: 'Gita Gupta', stage: 'decision', status: 'accepted' }),
        candidate({ full_name: 'Iris Ito', stage: 'decision' }),
        candidate({ full_name: 'Hugo Hall', stage: 'group_showcase', status: 'rejected' }),
      ],
      'final_round',
    )

    // Reset during the Decision round: not accepted, so never sent an acceptance.
    assert.deepEqual(names(groups.undecided), ['Finn Foster', 'Iris Ito'])
    assert.deepEqual(names(groups.advancing), ['Gita Gupta'])
    assert.deepEqual(names(groups.rejected), ['Hugo Hall'])
  })

  it('never counts a withdrawn candidate as undecided', () => {
    const groups = partitionByDecision(
      [candidate({ full_name: 'Ivy Irwin', status: 'withdrawn' })],
      'application',
    )
    assert.equal(groups.advancing.length + groups.rejected.length + groups.undecided.length, 0)
  })
})

describe('buildDecisionCsvRows', () => {
  const roster = [
    candidate({ full_name: 'Zoe Zhang', majors: 'Economics, Statistics' }, {
      meanScore: 8.456,
      lowScore: 7,
      highScore: 9.5,
      reviewsCount: 3,
    }),
    candidate({ full_name: 'Amy Allen' }),
  ]

  it('emits one schema, sorted by name, for every screen', () => {
    const rows = buildDecisionCsvRows(roster)
    assert.deepEqual(rows[0], [
      'Name',
      'Email',
      'Class',
      'Major',
      'Mean Score',
      'Low Score',
      'High Score',
      'Reviews',
    ])
    assert.deepEqual(rows[1], [
      'Amy Allen',
      'amy@ucla.edu',
      'Class of 2028',
      'Economics',
      '',
      '',
      '',
      '0',
    ])
    assert.deepEqual(rows[2], [
      'Zoe Zhang',
      'zoe@ucla.edu',
      'Class of 2028',
      'Economics, Statistics',
      '8.46',
      '7.00',
      '9.50',
      '3',
    ])
  })

  it('returns only the header row for an empty group', () => {
    assert.equal(buildDecisionCsvRows([]).length, 1)
  })
})
