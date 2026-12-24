import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { countSeatedNoShows } from '../lib/groupMoves'
import { fromLocalInput, isUpcomingMakeup, missedCandidates, toLocalInput } from '../lib/makeups'

const people = (...ids: string[]) => ids.map((application_id) => ({ application_id }))

describe('make-up groups (#175)', () => {
  const MEETS = '2027-01-20T02:00:00Z'
  const at = (time: string, ...ids: string[]) => new Map(ids.map((id) => [id, time]))

  it('a make-up is upcoming until someone in it checks in around its time', () => {
    const makeup = { is_makeup: true, scheduled_at: MEETS, members: people('a', 'b') }
    assert.equal(isUpcomingMakeup(makeup, at(MEETS, 'someone-else')), true)
    assert.equal(isUpcomingMakeup(makeup, at('2027-01-20T01:15:00+00:00', 'a')), false, 'a little early')
    assert.equal(isUpcomingMakeup(makeup, at('2027-01-19T02:00:00Z', 'a')), true, 'came to the regular session')
  })

  it('a make-up with no time stays upcoming; a regular group never is', () => {
    assert.equal(isUpcomingMakeup({ is_makeup: true, scheduled_at: null, members: people('a') }, at(MEETS, 'a')), true)
    assert.equal(isUpcomingMakeup({ is_makeup: false, members: people('a') }, new Map()), false)
  })

  it('the no-show count skips an upcoming make-up and includes one that has met', () => {
    const groups = [
      { is_makeup: false, members: people('r1', 'r2') },
      { is_makeup: true, scheduled_at: MEETS, members: people('m1', 'm2') },
    ]
    assert.equal(countSeatedNoShows(groups, at(MEETS, 'r1')), 1)
    assert.equal(countSeatedNoShows(groups, at(MEETS, 'r1', 'm1')), 2)
    assert.equal(countSeatedNoShows(groups, at('2027-01-19T02:00:00Z', 'r1', 'm1')), 1)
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
