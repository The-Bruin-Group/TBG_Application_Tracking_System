import type { DeliberationCandidate } from '../api/deliberation'
import type { GradeCohort, Stage } from '../types'
import { GRADE_COHORT_LABELS } from '../types'

export type CohortFilter = GradeCohort | 'all'
export type StatusFilter = 'all' | 'undecided' | 'advancing' | 'rejected'

/** The cohorts the roster offers, in the order the dropdown lists them. */
export const COHORT_ORDER = Object.keys(GRADE_COHORT_LABELS) as GradeCohort[]

/**
 * The roster's search and decision predicate — everything except cohort.
 *
 * Split out from the cohort test on purpose. The cohort counter has to show
 * how many candidates *each* cohort holds, which means counting a list that
 * has had the search and decision filters applied but NOT the cohort one.
 * Count the fully filtered list instead and picking "Freshman" drops every
 * other cohort to (0), which is exactly the number the reader wanted to see.
 */
export function matchesSearchAndStatus(
  candidate: DeliberationCandidate,
  opts: { searchQuery: string; statusFilter: StatusFilter; currentStage: Stage },
): boolean {
  const { searchQuery, statusFilter, currentStage } = opts
  const app = candidate.application

  if (
    statusFilter === 'undecided' &&
    (app.status !== 'in_progress' || app.stage !== currentStage)
  ) {
    return false
  }

  if (statusFilter === 'advancing') {
    const isAdvancing =
      app.status !== 'rejected' && (app.stage !== currentStage || app.status === 'accepted')
    if (!isAdvancing) return false
  }

  if (statusFilter === 'rejected' && app.status !== 'rejected') return false

  const q = searchQuery.trim().toLowerCase()
  if (!q) return true

  return (
    app.full_name.toLowerCase().includes(q) ||
    app.email.toLowerCase().includes(q) ||
    app.major.toLowerCase().includes(q)
  )
}

/** The cohort half of the roster filter. `'all'` lets everything through. */
export function matchesCohort(
  candidate: DeliberationCandidate,
  cohortFilter: CohortFilter,
): boolean {
  if (cohortFilter === 'all') return true
  return candidate.application.cohort === cohortFilter
}

/**
 * How many of these candidates sit in each cohort, plus the total.
 *
 * Every cohort is present in the result even at zero, so the dropdown can
 * render a count for an option nobody matched rather than hiding it. A
 * candidate whose cohort is missing or unrecognised counts toward `total`
 * only — the roster has nowhere to file it, and silently dropping it from
 * the total would make the numbers stop adding up.
 */
export function countByCohort(
  candidates: DeliberationCandidate[],
): Record<GradeCohort, number> & { total: number } {
  const counts = { total: candidates.length } as Record<GradeCohort, number> & { total: number }
  for (const cohort of COHORT_ORDER) counts[cohort] = 0

  for (const candidate of candidates) {
    const cohort = candidate.application.cohort
    if (cohort && cohort in GRADE_COHORT_LABELS) counts[cohort as GradeCohort] += 1
  }

  return counts
}
