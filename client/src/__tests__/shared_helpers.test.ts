import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { matchesPerson } from '../lib/personSearch'
import { countComparisons, pairKey } from '../lib/pairwiseMatching'
import { STAGE_ORDER, isLiveRound } from '../types'

// Helpers that used to exist as several copies. These pin the one that is left,
// above all where the copies disagreed.

describe('matchesPerson', () => {
  const ada = { full_name: 'Ada Lovelace', email: 'ada@ucla.edu', major: 'Applied Math' }

  it('matches name, email or major, in any case, ignoring outer spaces', () => {
    for (const q of ['lovelace', 'ADA@', '  applied m ']) assert.equal(matchesPerson(ada, q), true, q)
    assert.equal(matchesPerson(ada, 'economics'), false)
  })

  it('an empty query matches everyone', () => {
    assert.equal(matchesPerson(ada, '   '), true)
  })

  it('a person with no email or major is searched by name, not a crash', () => {
    // One of the five copies allowed for this; the other four threw.
    const partial = { full_name: 'Bo', email: null }
    assert.equal(matchesPerson(partial, 'bo'), true)
    assert.equal(matchesPerson(partial, 'math'), false)
  })
})

describe('pairwise helpers', () => {
  it('pairKey ignores the order of the two', () => {
    assert.equal(pairKey('b', 'a'), pairKey('a', 'b'))
    assert.notEqual(pairKey('a', 'b'), pairKey('a', 'c'))
  })

  it('countComparisons counts both sides, and leaves out anyone with none', () => {
    const row = (a: string, b: string) => ({ application_a_id: a, application_b_id: b })
    const counts = countComparisons([row('a', 'b'), row('c', 'a')])
    assert.deepEqual([...counts].sort(), [['a', 2], ['b', 1], ['c', 1]])
    assert.equal(counts.has('d'), false)
  })
})

describe('isLiveRound', () => {
  it('is the three rounds scored in person', () => {
    assert.deepEqual(STAGE_ORDER.filter(isLiveRound), ['coffee_chat', 'group_showcase', 'final_round'])
    assert.equal(isLiveRound(null), false)
  })
})
