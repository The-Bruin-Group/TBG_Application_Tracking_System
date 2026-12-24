import { COHORT_STAGES, type Application, type Stage } from '../types'

/**
 * Sorting for the Applicants roster.
 *
 * Pure, and deliberately separate from the screen: the comparisons carry the
 * judgement calls worth testing, and none of them need React to exercise.
 */

export type SortKey = 'applicant' | 'yearMajor' | 'round' | 'score'
export type SortDir = 'asc' | 'desc'

export interface RosterSort {
  key: SortKey
  dir: SortDir
}

/** The roster's resting order: alphabetical, which is what the server returns. */
export const DEFAULT_SORT: RosterSort = { key: 'applicant', dir: 'asc' }

/**
 * A candidate's score as a number, or null when the roster has none for them.
 *
 * Injected rather than computed here because the value lives in three different
 * maps on the screen (Bradley-Terry strengths, bias-adjusted means, plain
 * means) and which one applies depends on the candidate's round.
 */
export type ScoreOf = (app: Application) => number | null

/**
 * Whether sorting by score is meaningful right now.
 *
 * Only when the list is a single round. The column shows a Bradley-Terry
 * strength for the application round and a 1-to-5 mean for the interview
 * rounds, so ordering a mixed list by it would interleave two scales and read
 * as a ranking — 0.87 would sort below 4.2 while meaning nothing of the sort.
 * Every other key is comparable across rounds and stays available.
 *
 * Everyone who reached the application round is a mixed list too, so it does not
 * qualify; those who reached any later round all carry 1-to-5 means.
 *
 * Members always qualify: their roster is filtered to the cycle's current round
 * before it ever reaches here, and the round filter is an admin-only control.
 * Keying this off the filter alone would leave every member looking at a
 * permanently disabled header telling them to pick a round they cannot pick.
 *
 * "One round" is by the candidate's current stage. On the decision filter, rows
 * legitimately resolve to different earlier rounds via the score fallback — but
 * those are all 1-to-5 means and each cell names its round, so the scale is
 * still one scale.
 */
export const scoreSortable = (stageFilter: string, isAdmin: boolean, reached = false) =>
  !isAdmin || (stageFilter !== 'all' && !(reached && stageFilter === 'application'))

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
    case 'yearMajor':
      // Year first: the major is the sub-grouping within a class, not the
      // other way round.
      return a.grad_year - b.grad_year || a.major.localeCompare(b.major)
    case 'round':
      // Funnel position, never alphabetical — sorting the labels would file
      // Decision between Coffee Chat and Group Showcase.
      return COHORT_STAGES.indexOf(a.stage) - COHORT_STAGES.indexOf(b.stage)
    case 'score': {
      const sa = scoreOf(a)
      const sb = scoreOf(b)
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
  if (sort.key === 'score') {
    const sa = scoreOf(a)
    const sb = scoreOf(b)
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
