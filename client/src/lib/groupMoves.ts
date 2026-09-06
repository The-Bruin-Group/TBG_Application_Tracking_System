import type { ApplicantPool } from '../types'

export type GroupPoolLike = ApplicantPool | 'mixed'

/** The shape the picker needs from a group; a subset of `PnmGroup`. */
export interface MoveTargetGroup {
  id: string
  label: string
  pool: GroupPoolLike
  capacity: number
  memberPools: ApplicantPool[]
}

export interface MoveTargetOption {
  id: string
  label: string
  pool: GroupPoolLike
  memberCount: number
  capacity: number
  /** At capacity — the DB trigger would reject the move, so the row is inert. */
  full: boolean
  /** Moving here breaks the pure-pool draw and flips the group to 'mixed'. */
  crossPool: boolean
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
 * groups with room first, then cross-pool groups with room, then full groups
 * last (kept visible but disabled, so an admin can see WHY a group is not an
 * option rather than wondering where it went).
 *
 * Ties break on label, which is the generated "Coffee Chat Group 3" ordering.
 */
export function buildMoveTargets(
  applicantPool: ApplicantPool,
  currentGroupId: string | null,
  groups: MoveTargetGroup[],
): MoveTargetOption[] {
  return groups
    .filter((group) => group.id !== currentGroupId)
    .map((group): MoveTargetOption => {
      const memberCount = group.memberPools.length
      const full = memberCount >= group.capacity
      // A 'mixed' group already holds both pools, so nothing further breaks.
      const crossPool = group.pool !== 'mixed' && group.pool !== applicantPool
      return {
        id: group.id,
        label: group.label,
        pool: group.pool,
        memberCount,
        capacity: group.capacity,
        full,
        crossPool,
        disabled: full,
      }
    })
    .sort((a, b) => {
      if (a.full !== b.full) return a.full ? 1 : -1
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
  return derivePoolFromMembers([...group.memberPools, applicantPool], group.pool)
}
