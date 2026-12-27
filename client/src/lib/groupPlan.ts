import type { ApplicantPool } from '../types'
import { MAX_GROUP_SIZE } from './groupMoves'

const MIN_GROUP_SIZE = 2
const DEFAULT_GROUP_SIZE = 5

export interface GroupPlan {
  /** The fewest and most groups these people can be drawn into. */
  min: number
  max: number
  groups: number
  pools: { pool: ApplicantPool; groups: number; smallest: number; largest: number }[]
}

/**
 * What drawing these people into `wanted` groups would make, or null with nobody
 * to draw. Mirrors generate_pnm_groups, which does the drawing: each pool gets
 * its own groups, shared out by headcount.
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
  const f = range(fresh)
  const s = range(soph)
  const min = f.min + s.min
  const max = f.max + s.max

  const groups = Math.min(Math.max(wanted ?? f.usual + s.usual, min), max)
  const share = Math.round((groups * fresh) / people.length)
  const freshGroups = Math.min(Math.max(share, f.min, groups - s.max), f.max, groups - s.min)

  const pool = (name: ApplicantPool, n: number, count: number) => ({
    pool: name,
    groups: count,
    smallest: Math.floor(n / count),
    largest: Math.ceil(n / count),
  })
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
