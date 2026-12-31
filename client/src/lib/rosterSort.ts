import { COHORT_STAGES, type Application, type Stage } from '../types'

/**
 * Sorting for the Applicants roster.
 *
 * Pure, and deliberately separate from the screen: the comparisons carry the
 * judgement calls worth testing, and none of them need React to exercise.
 */

export type SortKey = 'applicant' | 'major' | 'year' | 'round' | 'score' | 'adjusted'
export type SortDir = 'asc' | 'desc'

export interface RosterSort {
  key: SortKey
  dir: SortDir
}

/** The roster's resting order: alphabetical, which is what the server returns. */
export const DEFAULT_SORT: RosterSort = { key: 'applicant', dir: 'asc' }

/**
 * A candidate's score, or its adjusted form, as a number. Null when the roster has none for them.
 * Injected because the value depends on which round the screen is showing.
 */
export type ScoreOf = (app: Application, key: 'score' | 'adjusted') => number | null

/**
 * Whether a candidate got at least as far as `stage`, wherever they ended up.
 * Withdrawn candidates are left out, matching the admin home's reached counts.
 */
export const hasReached = (app: Pick<Application, 'stage' | 'status'>, stage: Stage) =>
  app.status !== 'withdrawn' &&
  COHORT_STAGES.indexOf(app.stage) >= COHORT_STAGES.indexOf(stage)

/** Ascending, with a stable alphabetical tiebreak so equal keys never shuffle. */
function byName(a: Application, b: Application) {
  return a.full_name.localeCompare(b.full_name)
}

function primary(a: Application, b: Application, key: SortKey, scoreOf: ScoreOf): number {
  switch (key) {
    case 'applicant':
      return byName(a, b)
    case 'major':
      return a.major.localeCompare(b.major)
    case 'year':
      return a.grad_year - b.grad_year
    case 'round':
      // Funnel position, never alphabetical — sorting the labels would file
      // Decision between Coffee Chat and Group Showcase.
      return COHORT_STAGES.indexOf(a.stage) - COHORT_STAGES.indexOf(b.stage)
    case 'score':
    case 'adjusted': {
      const sa = scoreOf(a, key)
      const sb = scoreOf(b, key)
      if (sa === null || sb === null) return 0
      return sa - sb
    }
  }
}

/**
 * Compare two candidates under one sort.
 *
 * Unscored candidates sink to the bottom whichever way the score sort points.
 * Treating "no score" as the lowest value would make "worst first" surface
 * everyone nobody has reviewed yet, which buries the actual low scores under
 * rows that carry no judgement at all. So the null check happens before the
 * direction is applied, not inside the comparison.
 */
export function compareRoster(
  a: Application,
  b: Application,
  sort: RosterSort,
  scoreOf: ScoreOf,
): number {
  if (sort.key === 'score' || sort.key === 'adjusted') {
    const sa = scoreOf(a, sort.key)
    const sb = scoreOf(b, sort.key)
    if (sa === null && sb === null) return byName(a, b)
    if (sa === null) return 1
    if (sb === null) return -1
  }

  const delta = primary(a, b, sort.key, scoreOf)
  if (delta !== 0) return sort.dir === 'asc' ? delta : -delta
  // The tiebreak stays ascending in both directions: flipping it too would make
  // rows that are equal on the sorted key appear to move for no visible reason.
  return byName(a, b)
}

/** A sorted copy. The caller's array is left alone. */
export function sortRoster(
  apps: Application[],
  sort: RosterSort,
  scoreOf: ScoreOf,
): Application[] {
  return [...apps].sort((a, b) => compareRoster(a, b, sort, scoreOf))
}
