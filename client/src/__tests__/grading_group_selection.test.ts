import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildQueueGroups,
  groupProgress,
  groupSubmission,
  groupWindow,
  hostedGroupToOpen,
  orderQueueByGroups,
  pickNextGroup,
  type GroupMembership,
  type GroupProgress,
} from '../lib/gradingQueue.ts'

type Row = { app: { id: string }; done: boolean }

const row = (id: string, done = false): Row => ({ app: { id }, done })

/** A group of `size` applicants, ids prefixed by the label. */
function group(id: string, label: string, size: number): GroupMembership {
  return {
    id,
    label,
    members: Array.from({ length: size }, (_, i) => ({ application_id: `${id}-a${i + 1}` })),
  }
}

function rowsFor(...groups: GroupMembership[]): Row[] {
  return groups.flatMap((g) => g.members.map((m) => row(m.application_id)))
}

describe('Grading queue — real PNM group selection', () => {
  describe('Regression: groups are read, never inferred by fixed-size chunking', () => {
    it('keeps a seven-person group whole instead of splitting it 5 + 2', () => {
      const delta = group('g-delta', 'Delta', 7)
      const groups = buildQueueGroups([delta], rowsFor(delta))

      assert.ok(groups, 'a group with members must produce a bucket')
      assert.equal(groups.length, 1, 'one real group must render as one group, not two chunks')
      assert.equal(groups[0].label, 'Delta')
      assert.equal(groups[0].rows.length, 7, 'all seven members belong to the one group')
    })

    it('preserves each group at its own size when sizes differ', () => {
      const a = group('g-a', 'Alpha', 3)
      const b = group('g-b', 'Bravo', 8)
      const c = group('g-c', 'Charlie', 5)

      const groups = buildQueueGroups([a, b, c], rowsFor(a, b, c))

      assert.ok(groups)
      assert.deepEqual(
        groups.map((g) => [g.label, g.rows.length]),
        [['Alpha', 3], ['Bravo', 8], ['Charlie', 5]],
        'group sizes must come from membership, not a constant',
      )
    })

    it('shows exactly the chosen group when the queue is scoped by ?group=', () => {
      const a = group('g-a', 'Alpha', 4)
      const b = group('g-b', 'Bravo', 6)

      // listGradingQueue scoped the fetch to Bravo, so only its rows arrive.
      const groups = buildQueueGroups([a, b], rowsFor(b))

      assert.ok(groups)
      assert.equal(groups.length, 1, 'only the chosen group may appear')
      assert.equal(groups[0].id, 'g-b')
      assert.equal(groups[0].label, 'Bravo')
      assert.deepEqual(
        groups[0].rows.map((r) => r.app.id),
        b.members.map((m) => m.application_id),
        'the chosen group must contain exactly its own people',
      )
    })

    it('puts every applicant in the group they actually belong to', () => {
      const a = group('g-a', 'Alpha', 3)
      const b = group('g-b', 'Bravo', 3)
      const groups = buildQueueGroups([a, b], rowsFor(a, b))

      assert.ok(groups)
      for (const g of groups) {
        for (const r of g.rows) {
          assert.ok(
            r.app.id.startsWith(g.id),
            `${r.app.id} was placed in ${g.label}, which is not its group`,
          )
        }
      }
    })
  })

  describe('Ordering and navigation windows', () => {
    it('orders the queue so each group is contiguous', () => {
      const a = group('g-a', 'Alpha', 2)
      const b = group('g-b', 'Bravo', 3)
      // Arrive interleaved, as an unordered fetch may return them.
      const unordered = [row('g-b-a1'), row('g-a-a1'), row('g-b-a2'), row('g-a-a2'), row('g-b-a3')]

      const groups = buildQueueGroups([a, b], unordered)
      const ordered = orderQueueByGroups(groups, unordered)

      assert.deepEqual(ordered.map((r) => r.app.id), [
        'g-a-a1', 'g-a-a2', 'g-b-a1', 'g-b-a2', 'g-b-a3',
      ])
    })

    it('confines prev/next to the selected candidate’s own group', () => {
      const a = group('g-a', 'Alpha', 2)
      const b = group('g-b', 'Bravo', 7)
      const rows = rowsFor(a, b)
      const groups = buildQueueGroups([a, b], rows)
      const ordered = orderQueueByGroups(groups, rows)

      // Someone deep in the seven-person group: the window must span all seven,
      // not stop at a five-row boundary.
      const win = groupWindow(groups, ordered, 'g-b-a6')
      assert.equal(win.group?.label, 'Bravo')
      assert.equal(win.start, 2, 'Bravo begins after Alpha’s two members')
      assert.equal(win.end, 9, 'Bravo spans all seven of its members')
      assert.equal(win.index, 1, 'Bravo is the second group')
    })

    it('keeps applicants who are in no group, after the grouped ones', () => {
      const a = group('g-a', 'Alpha', 2)
      const latecomer = row('late-1')
      const rows = [...rowsFor(a), latecomer]

      const groups = buildQueueGroups([a], rows)
      const ordered = orderQueueByGroups(groups, rows)

      assert.equal(ordered.length, 3, 'nobody may be dropped from the queue')
      assert.equal(ordered[2].app.id, 'late-1', 'ungrouped applicants trail the groups')

      const win = groupWindow(groups, ordered, 'late-1')
      assert.equal(win.group, null)
      assert.deepEqual([win.start, win.end], [0, 3], 'an ungrouped candidate may reach the queue')
    })
  })

  describe('Group picker progress', () => {
    const hosted = (g: GroupMembership, ...hostIds: string[]) => ({
      ...g,
      hosts: hostIds.map((member_id) => ({ member_id })),
    })

    it('leaves the reviewer’s own application out of the total', () => {
      const a = group('g-a', 'Alpha', 3)
      const mine = { ...a, members: a.members.map((m, i) => (i === 0 ? { ...m, is_you: true } : m)) }
      assert.equal(groupProgress([hosted(mine)], () => false, 'me', null)[0].total, 2)
    })

    it('counts the reviewer’s graded members in every group, not just the loaded one', () => {
      const a = group('g-a', 'Alpha', 3)
      const b = group('g-b', 'Bravo', 4)
      const graded = new Set(['g-a-a1', 'g-a-a2', 'g-b-a4'])

      const progress = groupProgress([hosted(a), hosted(b)], (id) => graded.has(id), 'me', null)

      assert.deepEqual(
        progress.map((g) => [g.label, g.done, g.total]),
        [['Alpha', 2, 3], ['Bravo', 1, 4]],
      )
    })

    it('leaves withdrawn and rejected members out of the total, as the queue does', () => {
      const a = group('g-a', 'Alpha', 4)
      a.members[1].status = 'withdrawn'
      a.members[2].status = 'rejected'

      const [progress] = groupProgress([hosted(a)], (id) => id === 'g-a-a2', 'me', null)

      assert.equal(progress.total, 2, 'only the two active members can be graded')
      assert.equal(progress.done, 0, 'a withdrawn member’s old grade does not count')
    })

    it('marks only the groups this reviewer hosts', () => {
      const a = group('g-a', 'Alpha', 2)
      const b = group('g-b', 'Bravo', 2)

      const progress = groupProgress([hosted(a, 'someone-else'), hosted(b, 'someone-else', 'me')], () => false, 'me', null)

      assert.deepEqual(progress.map((g) => g.hosting), [false, true])
    })

    it('opens the hosted group whose session is on, or the first to come', () => {
      const at = (id: string, starts_at: string, hosting = true): GroupProgress =>
        ({ id, label: id, done: 0, total: 5, hosting, upcoming: false, starts_at })
      const groups = [at('mon', '2027-01-04T18:00:00Z'), at('not-mine', '2027-01-05T18:00:00Z', false), at('wed', '2027-01-06T18:00:00Z')]
      const open = (now: string) => hostedGroupToOpen(groups, Date.parse(now))
      assert.equal(open('2027-01-02T00:00:00Z'), 'mon')
      assert.equal(open('2027-01-05T18:30:00Z'), 'mon')
      assert.equal(open('2027-01-06T17:15:00Z'), 'wed')
      assert.equal(hostedGroupToOpen([], 0), null)
    })

    it('is empty when the round has no groups', () => {
      assert.deepEqual(groupProgress(null, () => true, 'me', null), [])
    })
  })

  describe('Next group', () => {
    const p = (id: string, done: number, total: number): GroupProgress => ({
      id, label: id, done, total, hosting: false, upcoming: false, starts_at: null,
    })

    it('moves forward in draw order to the next unfinished group', () => {
      const groups = [p('g1', 5, 5), p('g2', 5, 5), p('g3', 0, 5), p('g4', 0, 5)]
      assert.equal(pickNextGroup(groups, 'g2'), 'g3')
    })

    it('skips finished groups on the way', () => {
      const groups = [p('g1', 0, 5), p('g2', 5, 5), p('g3', 5, 5), p('g4', 1, 5)]
      assert.equal(pickNextGroup(groups, 'g1'), 'g4')
    })

    it('wraps past the end back to the start', () => {
      const groups = [p('g1', 2, 5), p('g2', 5, 5), p('g3', 5, 5)]
      assert.equal(pickNextGroup(groups, 'g3'), 'g1')
    })

    it('passes over a make-up that has not met, and offers it once it has', () => {
      const regular = { ...group('g1', 'Group 1', 1), hosts: [] }
      const current = { ...group('g2', 'Group 2', 1), hosts: [] }
      const makeup = { ...group('m1', 'Make-up 1', 1), hosts: [], is_makeup: true, scheduled_at: '2027-01-20T02:00:00Z' }
      const next = (checkIns: Map<string, string> | null) =>
        pickNextGroup(
          groupProgress([regular, current, makeup], (id) => id === 'g2-a1', 'me', checkIns), 'g2')
      assert.equal(next(null), 'g1')
      assert.equal(next(new Map()), 'g1')
      assert.equal(next(new Map([['m1-a1', '2027-01-20T02:05:00Z']])), 'm1')
    })

    it('never offers the group you are already on', () => {
      // Current group still has work (e.g. a candidate added after you finished).
      const groups = [p('g1', 5, 5), p('g2', 3, 5)]
      assert.equal(pickNextGroup(groups, 'g2'), null)
    })

    it('skips empty groups and returns null when everything is done', () => {
      const groups = [p('g1', 5, 5), p('g2', 0, 0), p('g3', 4, 4)]
      assert.equal(pickNextGroup(groups, 'g1'), null)
    })

    it('starts from the top when the current group is gone or unset', () => {
      const groups = [p('g1', 5, 5), p('g2', 0, 5)]
      assert.equal(pickNextGroup(groups, 'redrawn-away'), 'g2')
      assert.equal(pickNextGroup(groups, null), 'g2')
      assert.equal(pickNextGroup([], null), null)
    })
  })

  describe('Submitting a group', () => {
    const card = (id: string, ready: boolean, submitted = false, tooLong = false, absent = false) => ({
      id, ready, submitted, tooLong, absent,
    })

    it('holds the whole group while anyone is unscored', () => {
      const state = groupSubmission([card('a', true), card('b', false), card('c', true)])
      assert.equal(state.canSubmit, false, 'one scored card is not enough')
      assert.deepEqual(state.toSubmit, [], 'nobody may be submitted early')
      assert.equal(state.unscored, 1)
    })

    it('submits everyone still unsubmitted once all are scored', () => {
      const state = groupSubmission([card('a', true, true), card('b', true), card('c', true)])
      assert.equal(state.canSubmit, true)
      assert.deepEqual(state.toSubmit, ['b', 'c'], 'already-submitted cards are not sent again')
    })

    it('holds the group while a scored card has a note over the limit', () => {
      const state = groupSubmission([card('a', true), card('b', true, false, true)])
      assert.equal(state.canSubmit, false)
      assert.equal(state.tooLong, 1)
      assert.equal(state.unscored, 0)
    })

    it('has nothing to submit when everyone already is', () => {
      const state = groupSubmission([card('a', true, true), card('b', true, true)])
      assert.equal(state.canSubmit, false)
      assert.deepEqual(state.toSubmit, [])
    })

    it('does not let an absent, unscored candidate hold the group', () => {
      const state = groupSubmission([card('a', true), card('b', false, false, false, true), card('c', true)])
      assert.equal(state.canSubmit, true)
      assert.equal(state.unscored, 0)
      assert.deepEqual(state.toSubmit, ['a', 'c'], 'no review is sent for someone who was not there')
    })

    it('still submits an absent candidate who was scored anyway', () => {
      const state = groupSubmission([card('a', true), card('b', true, false, false, true)])
      assert.equal(state.canSubmit, true)
      assert.deepEqual(state.toSubmit, ['a', 'b'], 'check-in can lag the door')
    })

    it('still holds the group for an unscored candidate who is present', () => {
      const state = groupSubmission([card('a', false), card('b', false, false, false, true)])
      assert.equal(state.canSubmit, false)
      assert.equal(state.unscored, 1, 'only the present candidate counts')
    })

    it('has nothing to submit when the only one left is absent and unscored', () => {
      const state = groupSubmission([card('a', true, true), card('b', false, false, false, true)])
      assert.equal(state.canSubmit, false)
      assert.deepEqual(state.toSubmit, [])
    })
  })

  describe('Rounds without groups', () => {
    it('lists the queue flat when there are no groups', () => {
      const rows = [row('a1'), row('a2')]
      assert.equal(buildQueueGroups(null, rows), null)
      assert.equal(buildQueueGroups([], rows), null)
      assert.deepEqual(orderQueueByGroups(null, rows), rows)
    })

    it('lists flat when groups exist but none match the queue', () => {
      const a = group('g-a', 'Alpha', 2)
      assert.equal(buildQueueGroups([a], [row('unrelated')]), null)
    })
  })
})
