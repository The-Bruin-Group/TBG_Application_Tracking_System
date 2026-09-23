import type { ApplicantPool } from '../types'

export type GroupPoolLike = ApplicantPool | 'mixed'

/** The identity the picker needs for anyone already seated in a group. */
export interface MoveTargetMember {
  application_id: string
  full_name: string
  pool: ApplicantPool
}

/** The shape the picker needs from a group; a subset of `PnmGroup`. */
export interface MoveTargetGroup {
  id: string
  label: string
  pool: GroupPoolLike
  capacity: number
  members: MoveTargetMember[]
}

/** Someone in another group this applicant could trade places with. */
export interface SwapTargetOption {
  applicationId: string
  fullName: string
  pool: ApplicantPool
  /** Trading across pools: BOTH groups end up 'mixed', not just the one. */
  crossPool: boolean
}

export interface MoveTargetOption {
  id: string
  label: string
  pool: GroupPoolLike
  memberCount: number
  capacity: number
  /** At capacity — the DB trigger would reject a move into it. */
  full: boolean
  /** Moving here breaks the pure-pool draw and flips the group to 'mixed'. */
  crossPool: boolean
  /** A move would be refused. A swap with someone inside still works. */
  moveDisabled: boolean
  /**
   * Who could be traded with instead. Empty when the group has nobody, and
   * empty for an applicant who is in no group — swap_pnm_group_members refuses
   * unless BOTH sides are already seated, so offering it would be a lie.
   */
  swapTargets: SwapTargetOption[]
  /** Nothing can be done with this group: no free seat AND nobody to trade. */
  disabled: boolean
}

/**
 * Mirror of the `sync_pnm_group_pool` RPC, so the UI can say what a group's
 * badge will read AFTER a move without waiting for a refetch.
 *
 * Groups are drawn pure (all freshman or all sophomore_plus). One distinct pool
 * means the badge names it; more than one means 'mixed'. An empty group has
 * nothing to derive from, so the caller's existing pool stands.
 */
export function derivePoolFromMembers(
  memberPools: ApplicantPool[],
  currentPool: GroupPoolLike,
): GroupPoolLike {
  const distinct = new Set(memberPools)
  if (distinct.size === 0) return currentPool
  if (distinct.size === 1) return [...distinct][0]
  return 'mixed'
}

/**
 * The destination list for "move this applicant". Excludes the group they are
 * already in, and orders by how good a destination each group is: same-pool
 * groups with room first, then cross-pool groups with room, then groups that
 * can only be reached by a swap, then dead ends last (kept visible but inert,
 * so an admin can see WHY a group is not an option rather than wondering where
 * it went).
 *
 * A FULL group is no longer a dead end. A swap is net-zero on both groups, so
 * the capacity trigger never sees either one over its cap — which makes
 * trading the only way to reach a group that has no seat left.
 *
 * Ties break on label, which is the generated "Coffee Chat Group 3" ordering.
 */
export function buildMoveTargets(
  applicantPool: ApplicantPool,
  currentGroupId: string | null,
  groups: MoveTargetGroup[],
): MoveTargetOption[] {
  // Swapping needs both sides seated, so an unassigned applicant gets moves only.
  const canSwap = currentGroupId !== null

  return groups
    .filter((group) => group.id !== currentGroupId)
    .map((group): MoveTargetOption => {
      const memberCount = group.members.length
      const full = memberCount >= group.capacity
      // A 'mixed' group already holds both pools, so nothing further breaks.
      const crossPool = group.pool !== 'mixed' && group.pool !== applicantPool
      const swapTargets: SwapTargetOption[] = canSwap
        ? group.members.map((member) => ({
            applicationId: member.application_id,
            fullName: member.full_name,
            pool: member.pool,
            crossPool: member.pool !== applicantPool,
          }))
        : []
      return {
        id: group.id,
        label: group.label,
        pool: group.pool,
        memberCount,
        capacity: group.capacity,
        full,
        crossPool,
        moveDisabled: full,
        swapTargets,
        disabled: full && swapTargets.length === 0,
      }
    })
    .sort((a, b) => {
      if (a.disabled !== b.disabled) return a.disabled ? 1 : -1
      if (a.moveDisabled !== b.moveDisabled) return a.moveDisabled ? 1 : -1
      if (a.crossPool !== b.crossPool) return a.crossPool ? 1 : -1
      return a.label.localeCompare(b.label, undefined, { numeric: true })
    })
}

/**
 * The pool a group's badge will read once `applicantPool` joins it — used to
 * warn before a cross-pool move, not to write anything.
 */
export function poolAfterAdding(
  group: MoveTargetGroup,
  applicantPool: ApplicantPool,
): GroupPoolLike {
  return derivePoolFromMembers([...group.members.map((m) => m.pool), applicantPool], group.pool)
}

/**
 * Both groups' badges after a swap. A move can only ever change ONE group's
 * pool; a trade changes both, and a cross-pool trade turns both 'mixed' at
 * once — so the warning has to name both or it understates what happens.
 *
 * Derived from the member lists rather than from passed-in pools, so the
 * preview cannot disagree with the roster the picker is showing.
 */
export function poolsAfterSwap(input: {
  fromGroup: MoveTargetGroup
  toGroup: MoveTargetGroup
  applicationId: string
  partnerApplicationId: string
}): { from: GroupPoolLike; to: GroupPoolLike } {
  const { fromGroup, toGroup, applicationId, partnerApplicationId } = input

  const applicant = fromGroup.members.find((m) => m.application_id === applicationId)
  const partner = toGroup.members.find((m) => m.application_id === partnerApplicationId)

  const fromPools = fromGroup.members
    .filter((m) => m.application_id !== applicationId)
    .map((m) => m.pool)
  if (partner) fromPools.push(partner.pool)

  const toPools = toGroup.members
    .filter((m) => m.application_id !== partnerApplicationId)
    .map((m) => m.pool)
  if (applicant) toPools.push(applicant.pool)

  return {
    from: derivePoolFromMembers(fromPools, fromGroup.pool),
    to: derivePoolFromMembers(toPools, toGroup.pool),
  }
}

/**
 * How many seated applicants never checked in — the number the bulk sweep
 * would pull out.
 *
 * Returns **null** while attendance has not loaded, which is the whole point:
 * an empty Set and an unloaded Set are the same shape but opposite meanings,
 * and treating "not loaded yet" as "nobody came" would offer to empty every
 * group in the round. The database refuses that case too, but the button
 * should never get that far.
 */
export function countSeatedNoShows(
  groups: { members: { application_id: string }[] }[],
  checkedInAppIds: Set<string> | null,
): number | null {
  if (!checkedInAppIds) return null
  return groups.reduce(
    (n, group) => n + group.members.filter((m) => !checkedInAppIds.has(m.application_id)).length,
    0,
  )
}
