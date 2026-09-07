import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildQueueGroups,
  groupWindow,
  orderQueueByGroups,
  type GroupMembership,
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
