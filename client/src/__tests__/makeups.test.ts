import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { countSeatedNoShows } from '../lib/groupMoves'
import { fromLocalInput, isUpcomingGroup, missedCandidates, toLocalInput } from '../lib/makeups'

const people = (...ids: string[]) => ids.map((application_id) => ({ application_id }))

describe('make-up groups (#175)', () => {
  const MEETS = '2027-01-20T02:00:00Z'
  const at = (time: string, ...ids: string[]) => new Map(ids.map((id) => [id, time]))

  it('a make-up is upcoming until someone in it checks in around its time', () => {
    const makeup = { is_makeup: true, scheduled_at: MEETS, members: people('a', 'b') }
    assert.equal(isUpcomingGroup(makeup, at(MEETS, 'someone-else'), []), true)
    assert.equal(isUpcomingGroup(makeup, at('2027-01-20T01:15:00+00:00', 'a'), []), false, 'a little early')
    assert.equal(isUpcomingGroup(makeup, at('2027-01-19T02:00:00Z', 'a'), []), true, 'came to the regular session')
  })

  it('a make-up with no time stays upcoming; a regular group never is', () => {
    assert.equal(isUpcomingGroup({ is_makeup: true, scheduled_at: null, members: people('a') }, at(MEETS, 'a'), []), true)
    assert.equal(isUpcomingGroup({ is_makeup: false, members: people('a') }, new Map(), []), false)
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

  it('a session has met once it has started and someone in any of its groups checked in', () => {
    const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString()
    const inSession = (session_id: string, starts: number, ...ids: string[]) =>
      ({ session_id, scheduled_at: hours(starts), members: people(...ids) })
    const [one, two, later] = [inSession('s1', -1, 'a', 'b'), inSession('s1', -1, 'c'), inSession('s2', 24, 'd', 'e')]
    const groups = [one, two, later]
    const upcoming = (...ids: string[]) => groups.map((g) => isUpcomingGroup(g, at(hours(0), ...ids), groups))
    assert.deepEqual(upcoming(), [true, true, true])
    assert.deepEqual(upcoming('a'), [false, false, true])
    assert.deepEqual(upcoming('d'), [true, true, true], 'checked in early')
    assert.equal(countSeatedNoShows(groups, at(hours(0), 'a', 'd')), 2)
  })

  it('a group with no session waits for someone in it, only where others have sessions', () => {
    const bare = { members: people('a', 'b') }
    const drawn = { session_id: 's1', scheduled_at: MEETS, members: people('c') }
    assert.equal(isUpcomingGroup(bare, at(MEETS, 'c'), [bare, drawn]), true)
    assert.equal(isUpcomingGroup(bare, at(MEETS, 'a'), [bare, drawn]), false)
    assert.equal(isUpcomingGroup(bare, at(MEETS, 'c'), [bare]), false)
    assert.equal(isUpcomingGroup(bare, at(MEETS, 'c'), [bare, { ...drawn, is_makeup: true }]), false)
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
