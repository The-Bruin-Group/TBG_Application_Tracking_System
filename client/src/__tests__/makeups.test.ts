import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { countSeatedNoShows } from '../lib/groupMoves'
import { fromLocalInput, isUpcomingMakeup, missedCandidates, toLocalInput } from '../lib/makeups'

const people = (...ids: string[]) => ids.map((application_id) => ({ application_id }))

describe('make-up groups (#175)', () => {
  it('a make-up is upcoming until someone in it checks in; a regular group never is', () => {
    const makeup = { is_makeup: true, members: people('a', 'b') }
    assert.equal(isUpcomingMakeup(makeup, new Set(['someone-else'])), true)
    assert.equal(isUpcomingMakeup(makeup, new Set(['a'])), false)
    assert.equal(isUpcomingMakeup({ is_makeup: false, members: people('a') }, new Set()), false)
  })

  it('the no-show count skips an upcoming make-up and includes one that has met', () => {
    const groups = [
      { is_makeup: false, members: people('r1', 'r2') },
      { is_makeup: true, members: people('m1', 'm2') },
    ]
    assert.equal(countSeatedNoShows(groups, new Set(['r1'])), 1)
    assert.equal(countSeatedNoShows(groups, new Set(['r1', 'm1'])), 2)
  })

  it('splits the missed by whether a make-up is planned, and drops who came', () => {
    assert.deepEqual(missedCandidates(people('a', 'b', 'c'), people('a'), ['b']), {
      waiting: people('b'),
      unresolved: people('c'),
    })
  })

  it('is null while anything is still loading, never "nobody missed it"', () => {
    assert.equal(missedCandidates(people('a'), undefined, []), null)
    assert.equal(missedCandidates(undefined, [], []), null)
    assert.equal(missedCandidates(people('a'), [], undefined), null)
  })

  it('a time survives the round trip through the input, and blank is no time', () => {
    const iso = '2027-01-20T02:30:00.000Z'
    assert.equal(fromLocalInput(toLocalInput(iso)), iso)
    assert.equal(toLocalInput(null), '')
    assert.equal(fromLocalInput(''), null)
  })
})
