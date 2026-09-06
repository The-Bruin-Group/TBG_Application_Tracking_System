import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildMoveTargets,
  derivePoolFromMembers,
  poolAfterAdding,
  type MoveTargetGroup,
} from '../lib/groupMoves.ts'

/**
 * Destination-picker contract for moving an applicant between PNM groups
 * (client/src/lib/groupMoves.ts), the pure core behind MoveApplicantMenu.
 *
 * Two DB rules constrain what the picker may offer, and these assertions pin
 * the UI to them rather than to a layout:
 *
 *  1. CAPACITY — check_group_capacity() rejects a move into a group already at
 *     capacity, so a full group must never be presented as clickable. It stays
 *     LISTED, though: an admin needs to see that Group 2 exists and is full,
 *     not watch it disappear.
 *  2. POOL — groups are drawn pure (all freshman or all sophomore_plus), and
 *     sync_pnm_group_pool() re-derives the badge from the members. A cross-pool
 *     move is allowed but must be flagged, because it flips the destination to
 *     'mixed'. derivePoolFromMembers mirrors that RPC exactly, in both
 *     directions — including a group that becomes pure again.
 */

function group(over: Partial<MoveTargetGroup> & { id: string }): MoveTargetGroup {
  return {
    label: `Group ${over.id}`,
    pool: 'freshman',
    capacity: 5,
    memberPools: [],
    ...over,
  }
}

/** Five freshman seats, `n` of them taken. */
function freshmanGroup(id: string, filled: number, capacity = 5): MoveTargetGroup {
  return group({
    id,
    label: `Coffee Chat Group ${id}`,
    pool: 'freshman',
    capacity,
    memberPools: Array.from({ length: filled }, () => 'freshman' as const),
  })
}

function sophomoreGroup(id: string, filled: number, capacity = 5): MoveTargetGroup {
  return group({
    id,
    label: `Coffee Chat Group ${id}`,
    pool: 'sophomore_plus',
    capacity,
    memberPools: Array.from({ length: filled }, () => 'sophomore_plus' as const),
  })
}

describe('derivePoolFromMembers — mirrors sync_pnm_group_pool', () => {
  it('names the single pool when the group is pure', () => {
    assert.equal(derivePoolFromMembers(['freshman', 'freshman'], 'mixed'), 'freshman')
    assert.equal(
      derivePoolFromMembers(['sophomore_plus', 'sophomore_plus'], 'mixed'),
      'sophomore_plus',
    )
  })

  it('reports mixed as soon as two pools share a group', () => {
    assert.equal(derivePoolFromMembers(['freshman', 'sophomore_plus'], 'freshman'), 'mixed')
  })

  it('drops back OUT of mixed when the last odd member leaves', () => {
    // The reverse direction matters as much as the forward one: undoing a
    // cross-pool move must restore the honest badge, not strand 'mixed'.
    assert.equal(derivePoolFromMembers(['freshman', 'freshman'], 'mixed'), 'freshman')
  })

  it('leaves an emptied group with the pool it was drawn as', () => {
    // Nothing to derive from; the label still says which pool it was for.
    assert.equal(derivePoolFromMembers([], 'sophomore_plus'), 'sophomore_plus')
  })
})

describe('poolAfterAdding — the badge preview shown before a move', () => {
  it('is unchanged for a same-pool move', () => {
    assert.equal(poolAfterAdding(freshmanGroup('1', 2), 'freshman'), 'freshman')
  })

  it('becomes mixed for a cross-pool move', () => {
    assert.equal(poolAfterAdding(freshmanGroup('1', 2), 'sophomore_plus'), 'mixed')
  })

  it('stays mixed when the destination already holds both pools', () => {
    const both = group({
      id: '9',
      pool: 'mixed',
      memberPools: ['freshman', 'sophomore_plus'],
    })
    assert.equal(poolAfterAdding(both, 'freshman'), 'mixed')
  })
})

describe('buildMoveTargets', () => {
  const groups = [
    freshmanGroup('1', 5), // full, same pool
    freshmanGroup('2', 3), // room, same pool
    sophomoreGroup('3', 2), // room, cross pool
    freshmanGroup('4', 0), // room, same pool
  ]

  it('never offers the group the applicant is already in', () => {
    const ids = buildMoveTargets('freshman', '2', groups).map((t) => t.id)
    assert.ok(!ids.includes('2'))
    assert.equal(ids.length, groups.length - 1)
  })

  it('offers every group when the applicant has none (the unassigned path)', () => {
    assert.equal(buildMoveTargets('freshman', null, groups).length, groups.length)
  })

  it('lists a full group but never lets it be clicked', () => {
    const full = buildMoveTargets('freshman', null, groups).find((t) => t.id === '1')
    assert.ok(full, 'a full group must stay visible so the admin can see why')
    assert.equal(full.full, true)
    assert.equal(full.disabled, true)
  })

  it('leaves groups with a free seat enabled, including an empty one', () => {
    const targets = buildMoveTargets('freshman', null, groups)
    for (const id of ['2', '3', '4']) {
      const target = targets.find((t) => t.id === id)!
      assert.equal(target.disabled, false, `group ${id} has room and must be selectable`)
    }
  })

  it('flags a cross-pool destination and only a cross-pool destination', () => {
    const targets = buildMoveTargets('freshman', null, groups)
    assert.equal(targets.find((t) => t.id === '3')!.crossPool, true)
    assert.equal(targets.find((t) => t.id === '2')!.crossPool, false)
  })

  it('does not flag a group that is already mixed', () => {
    // Nothing further breaks by adding to a group that already holds both.
    const mixed = group({ id: '5', pool: 'mixed', memberPools: ['freshman', 'sophomore_plus'] })
    const target = buildMoveTargets('freshman', null, [mixed])[0]
    assert.equal(target.crossPool, false)
    assert.equal(target.disabled, false)
  })

  it('ranks same-pool-with-room first, then cross-pool, then full', () => {
    const order = buildMoveTargets('freshman', null, groups).map((t) => t.id)
    // 4 and 2 are same-pool with room (label order), 3 is cross-pool, 1 is full.
    assert.deepEqual(order, ['2', '4', '3', '1'])
  })

  it('orders labels numerically, not lexicographically', () => {
    // "Group 10" must not sort between "Group 1" and "Group 2".
    const many = [freshmanGroup('10', 0), freshmanGroup('2', 0), freshmanGroup('1', 0)]
    const order = buildMoveTargets('freshman', null, many).map((t) => t.label)
    assert.deepEqual(order, [
      'Coffee Chat Group 1',
      'Coffee Chat Group 2',
      'Coffee Chat Group 10',
    ])
  })

  it('reports seats as taken/capacity so the picker can render "3/5"', () => {
    const target = buildMoveTargets('freshman', null, groups).find((t) => t.id === '2')!
    assert.equal(target.memberCount, 3)
    assert.equal(target.capacity, 5)
  })

  it('treats an over-capacity group as full rather than negative-seated', () => {
    // Groups drawn at greatest(p_size, take) can exceed a later-lowered target.
    const over = freshmanGroup('7', 6, 5)
    const target = buildMoveTargets('freshman', null, [over])[0]
    assert.equal(target.full, true)
    assert.equal(target.disabled, true)
  })

  it('returns nothing when the only group is the one they are in', () => {
    // MoveApplicantMenu disables its trigger on an empty list rather than
    // opening a popover with no destinations.
    assert.deepEqual(buildMoveTargets('freshman', '2', [freshmanGroup('2', 1)]), [])
  })
})
