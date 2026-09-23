import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { ApplicantPool } from '../types'
import {
  buildMoveTargets,
  derivePoolFromMembers,
  poolAfterAdding,
  poolsAfterSwap,
  countSeatedNoShows,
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
 *
 * Capacity constrains MOVES only. swap_pnm_group_members is net-zero on both
 * groups, so the trigger never sees either over its cap — a full group is a
 * legal swap destination and must stay reachable that way.
 */

function group(over: Partial<MoveTargetGroup> & { id: string }): MoveTargetGroup {
  return {
    label: `Group ${over.id}`,
    pool: 'freshman',
    capacity: 5,
    members: [],
    ...over,
  }
}

/** `n` members of one pool, with ids stable per group so swaps can name them. */
function members(groupId: string, filled: number, pool: ApplicantPool) {
  return Array.from({ length: filled }, (_unused, i) => ({
    application_id: `${groupId}-m${i}`,
    full_name: `Member ${groupId}-${i}`,
    pool,
  }))
}

/** Five freshman seats, `n` of them taken. */
function freshmanGroup(id: string, filled: number, capacity = 5): MoveTargetGroup {
  return group({
    id,
    label: `Coffee Chat Group ${id}`,
    pool: 'freshman',
    capacity,
    members: members(id, filled, 'freshman'),
  })
}

function sophomoreGroup(id: string, filled: number, capacity = 5): MoveTargetGroup {
  return group({
    id,
    label: `Coffee Chat Group ${id}`,
    pool: 'sophomore_plus',
    capacity,
    members: members(id, filled, 'sophomore_plus'),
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
      members: [...members('b', 1, 'freshman'), ...members('bx', 1, 'sophomore_plus')],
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
    const mixed = group({
      id: '5',
      pool: 'mixed',
      members: [...members('5', 1, 'freshman'), ...members('5x', 1, 'sophomore_plus')],
    })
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

describe('buildMoveTargets — swap targets', () => {
  const groups = [
    freshmanGroup('1', 5), // FULL, same pool
    freshmanGroup('2', 3), // room, same pool — where our applicant sits
    sophomoreGroup('3', 2), // room, cross pool
    freshmanGroup('4', 0), // empty
  ]

  it('makes a FULL group reachable by trading, not a dead end', () => {
    // check_group_capacity() rejects a move in, but a swap is net-zero, so the
    // group never goes over its cap and the row must stay live.
    const full = buildMoveTargets('freshman', '2', groups).find((t) => t.id === '1')!
    assert.equal(full.full, true)
    assert.equal(full.moveDisabled, true, 'a move into a full group would be refused')
    assert.equal(full.disabled, false, 'but trading with someone inside still works')
    assert.equal(full.swapTargets.length, 5)
  })

  it('offers no swaps at all to an applicant who is in no group', () => {
    // swap_pnm_group_members refuses unless BOTH sides are seated, so offering
    // it on the unassigned card would be a lie the server then rejects.
    const targets = buildMoveTargets('freshman', null, groups)
    for (const t of targets) assert.deepEqual(t.swapTargets, [], t.id)
    // And with no trade available, a full group goes back to being a dead end.
    assert.equal(targets.find((t) => t.id === '1')!.disabled, true)
  })

  it('names each swap partner and flags only the cross-pool ones', () => {
    const targets = buildMoveTargets('freshman', '2', groups)
    const samePool = targets.find((t) => t.id === '1')!.swapTargets[0]
    assert.equal(samePool.applicationId, '1-m0')
    assert.equal(samePool.fullName, 'Member 1-0')
    assert.equal(samePool.crossPool, false)

    const crossPool = targets.find((t) => t.id === '3')!.swapTargets[0]
    assert.equal(crossPool.pool, 'sophomore_plus')
    assert.equal(crossPool.crossPool, true, 'trading pools turns BOTH groups mixed')
  })

  it('never offers a trade with the applicant\'s own group-mates', () => {
    const ids = buildMoveTargets('freshman', '2', groups)
      .flatMap((t) => t.swapTargets.map((sw) => sw.applicationId))
    assert.ok(!ids.some((id) => id.startsWith('2-')), 'group 2 is excluded entirely')
  })

  it('offers nothing for an empty group beyond the move itself', () => {
    const empty = buildMoveTargets('freshman', '2', groups).find((t) => t.id === '4')!
    assert.deepEqual(empty.swapTargets, [])
    assert.equal(empty.disabled, false, 'it still has a free seat')
  })

  it('is a true dead end only with no seat AND nobody to trade with', () => {
    const shut = group({ id: '9', capacity: 0, members: [] })
    const target = buildMoveTargets('freshman', '2', [shut])[0]
    assert.equal(target.full, true)
    assert.equal(target.swapTargets.length, 0)
    assert.equal(target.disabled, true)
  })

  it('ranks rooms first, then swap-only groups, then dead ends', () => {
    const shut = group({ id: '9', label: 'Coffee Chat Group 9', capacity: 0, members: [] })
    const order = buildMoveTargets('freshman', '2', [...groups, shut]).map((t) => t.id)
    // 4 then 3: same-pool room, cross-pool room; 1 is full but swappable; 9 is inert.
    assert.deepEqual(order, ['4', '3', '1', '9'])
  })
})

describe('poolsAfterSwap — the badge preview for a trade', () => {
  it('leaves both groups pure when the pools match', () => {
    const from = freshmanGroup('1', 2)
    const to = freshmanGroup('2', 2)
    assert.deepEqual(
      poolsAfterSwap({
        fromGroup: from,
        toGroup: to,
        applicationId: '1-m0',
        partnerApplicationId: '2-m0',
      }),
      { from: 'freshman', to: 'freshman' },
    )
  })

  it('turns BOTH groups mixed on a cross-pool trade', () => {
    // A move only ever dirties one group; a trade dirties both at once, which
    // is why the warning cannot reuse poolAfterAdding.
    const from = freshmanGroup('1', 2)
    const to = sophomoreGroup('2', 2)
    assert.deepEqual(
      poolsAfterSwap({
        fromGroup: from,
        toGroup: to,
        applicationId: '1-m0',
        partnerApplicationId: '2-m0',
      }),
      { from: 'mixed', to: 'mixed' },
    )
  })

  it('drops both groups back out of mixed when a trade restores purity', () => {
    // Mirrors sync_pnm_group_pool running on BOTH sides of the swap.
    const from = group({
      id: '1',
      pool: 'mixed',
      members: [
        { application_id: 'f1', full_name: 'F One', pool: 'freshman' },
        { application_id: 's1', full_name: 'S One', pool: 'sophomore_plus' },
      ],
    })
    const to = group({
      id: '2',
      pool: 'mixed',
      members: [
        { application_id: 's2', full_name: 'S Two', pool: 'sophomore_plus' },
        { application_id: 'f2', full_name: 'F Two', pool: 'freshman' },
      ],
    })
    assert.deepEqual(
      poolsAfterSwap({
        fromGroup: from,
        toGroup: to,
        applicationId: 'f1',
        partnerApplicationId: 's2',
      }),
      { from: 'sophomore_plus', to: 'freshman' },
    )
  })

  it('leaves a two-member group pure when both sides share a pool', () => {
    const from = freshmanGroup('1', 1)
    const to = freshmanGroup('2', 1)
    const after = poolsAfterSwap({
      fromGroup: from,
      toGroup: to,
      applicationId: '1-m0',
      partnerApplicationId: '2-m0',
    })
    assert.deepEqual(after, { from: 'freshman', to: 'freshman' })
  })
})

describe('countSeatedNoShows — the gate on the bulk sweep', () => {
  const groups = [freshmanGroup('1', 2), freshmanGroup('2', 3)]

  it('is null while attendance has not loaded, NOT zero', () => {
    // An unloaded Set and an empty one are the same shape and opposite
    // meanings. Reading "not loaded" as "nobody came" would arm a button that
    // empties every group in the round.
    assert.equal(countSeatedNoShows(groups, null), null)
  })

  it('counts everyone seated when nobody has checked in yet', () => {
    assert.equal(countSeatedNoShows(groups, new Set()), 5)
  })

  it('counts only the seated applicants with no check-in', () => {
    assert.equal(countSeatedNoShows(groups, new Set(['1-m0', '2-m0', '2-m1'])), 2)
  })

  it('is zero — not null — once everyone seated has checked in', () => {
    // Zero disables the button for a different reason than null does, and the
    // page tells the admin which: "everyone has checked in" vs "still loading".
    const all = new Set(groups.flatMap((g) => g.members.map((m) => m.application_id)))
    assert.equal(countSeatedNoShows(groups, all), 0)
  })

  it('ignores check-ins for applicants who are in no group', () => {
    assert.equal(countSeatedNoShows(groups, new Set(['someone-else'])), 5)
  })
})
