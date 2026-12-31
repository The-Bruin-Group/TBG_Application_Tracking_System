import { GROUP_POOL_LABELS, type ApplicantPool, type GroupPool } from '../types'
import { MAX_GROUP_SIZE } from './groupMoves'

const MIN_GROUP_SIZE = 2
const DEFAULT_GROUP_SIZE = 5
/** A pool smaller than this is mixed in with the other. */
const MIN_POOL = 3

export interface GroupPlan {
  /** The fewest and most groups these people can be drawn into. */
  min: number
  max: number
  groups: number
  pools: { pool: GroupPool; groups: number; smallest: number; largest: number }[]
}

/**
 * What drawing these people into `wanted` groups would make, or null with nobody
 * to draw. Mirrors draw_groups_core, which does the drawing: each pool gets
 * its own groups, shared out by headcount, unless one has too few people.
 */
export function planGroups(people: { pool: ApplicantPool }[], wanted: number | null): GroupPlan | null {
  if (people.length === 0) return null
  const fresh = people.filter((p) => p.pool === 'freshman').length
  const soph = people.length - fresh

  const range = (n: number) => {
    const min = Math.ceil(n / MAX_GROUP_SIZE)
    return {
      min,
      max: Math.max(min, Math.floor(n / MIN_GROUP_SIZE)),
      usual: n && Math.max(1, Math.round(n / DEFAULT_GROUP_SIZE)),
    }
  }
  const pool = (name: GroupPool, n: number, count: number) => ({
    pool: name,
    groups: count,
    smallest: Math.floor(n / count),
    largest: Math.ceil(n / count),
  })

  const smaller = Math.min(fresh, soph)
  if (smaller > 0 && smaller < MIN_POOL) {
    const { min, max, usual } = range(people.length)
    const groups = Math.min(Math.max(wanted ?? usual, min), max)
    return { min, max, groups, pools: [pool('mixed', people.length, groups)] }
  }

  const f = range(fresh)
  const s = range(soph)
  const min = f.min + s.min
  const max = f.max + s.max

  const groups = Math.min(Math.max(wanted ?? f.usual + s.usual, min), max)
  const share = Math.round((groups * fresh) / people.length)
  const freshGroups = Math.min(Math.max(share, f.min, groups - s.max), f.max, groups - s.min)

  return {
    min,
    max,
    groups,
    pools: [
      ...(fresh > 0 ? [pool('freshman', fresh, freshGroups)] : []),
      ...(soph > 0 ? [pool('sophomore_plus', soph, groups - freshGroups)] : []),
    ],
  }
}

/** What a draw would make, like "Makes 2 Freshman groups of 5–6." */
export const planSummary = (plan: GroupPlan) =>
  `Makes ${plan.pools
    .map(
      (p) =>
        `${p.groups} ${GROUP_POOL_LABELS[p.pool]} group${p.groups === 1 ? '' : 's'} of ${p.smallest === p.largest ? p.largest : `${p.smallest}–${p.largest}`}`,
    )
    .join(', ')}.`
