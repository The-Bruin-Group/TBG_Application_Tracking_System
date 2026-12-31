import { COHORT_STAGES, type Application, type Stage } from '../types'
import { hasReached, type SortKey } from './rosterSort'

/** What the Applicants page shows for each round. Pure, so the rules can be tested without the screen. */

export type RosterTab = Stage | 'all'

export type ColumnKey =
  | 'applicant'
  | 'round'
  | 'major'
  | 'year'
  | 'score'
  | 'adjusted'
  | 'reviews'
  | 'scoredIn'
  | 'referrals'
  | 'decision'

export interface Column {
  key: ColumnKey
  label: string
  /** Relative width. Fixed per column, so scrolling a long major into view never moves the others. */
  width: number
  sort?: SortKey
  numeric?: boolean
}

const APPLICANT: Column = { key: 'applicant', label: 'Applicant', width: 28, sort: 'applicant' }
const MAJOR: Column = { key: 'major', label: 'Major', width: 23, sort: 'major' }
const YEAR: Column = { key: 'year', label: 'Year', width: 9, sort: 'year' }
const DECISION: Column = { key: 'decision', label: 'Decision', width: 15 }
const STRENGTH_COLUMN: Column = { key: 'score', label: 'Strength', width: 11, sort: 'score', numeric: true }
const SCORE: Column = { ...STRENGTH_COLUMN, label: 'Score' }
const REFERRALS: Column = { key: 'referrals', label: 'Referred by', width: 24 }

/**
 * The columns for one round. Every score in a column is on one scale: "All" has
 * none, because a resume round strength and a 1 to 5 mean can't be compared.
 *
 * Members never see decisions, or how other people graded. That includes the
 * resume round's strength, which would sway someone still comparing.
 */
export function columnsFor(isAdmin: boolean, tab: RosterTab): Column[] {
  if (!isAdmin) {
    return tab === 'application' ? [APPLICANT, MAJOR, YEAR, REFERRALS] : [APPLICANT, MAJOR, YEAR]
  }
  switch (tab) {
    case 'all':
      return [APPLICANT, { key: 'round', label: 'Round', width: 22, sort: 'round' }, MAJOR, YEAR, DECISION]
    case 'application':
      return [APPLICANT, MAJOR, YEAR, STRENGTH_COLUMN, REFERRALS, DECISION]
    case 'decision':
      return [APPLICANT, MAJOR, YEAR, SCORE, { key: 'scoredIn', label: 'Scored in', width: 17 }, DECISION]
    default:
      return [
        APPLICANT,
        MAJOR,
        YEAR,
        SCORE,
        { key: 'adjusted', label: 'Adjusted', width: 11, sort: 'adjusted', numeric: true },
        { key: 'reviews', label: 'Reviews', width: 10, numeric: true },
        DECISION,
      ]
  }
}

/** Which rounds' people a tab holds: those in it, those who also moved on, or (from the admin home's counts) everyone who reached it. */
export type RosterScope = 'here' | 'later' | 'reached'

export function inTab(app: Pick<Application, 'stage' | 'status'>, tab: RosterTab, scope: RosterScope): boolean {
  if (tab === 'all') return true
  // Whoever withdrew has not "reached" a round, but adding people must never drop them from the one they are in.
  if (scope !== 'reached' && app.stage === tab) return true
  return scope !== 'here' && hasReached(app, tab)
}

/** What became of someone in the round being looked at. Null while nothing has. */
export function outcomeIn(app: Pick<Application, 'stage' | 'status'>, tab: RosterTab) {
  if (tab !== 'all' && COHORT_STAGES.indexOf(app.stage) > COHORT_STAGES.indexOf(tab)) return 'advanced'
  return app.status === 'in_progress' ? null : app.status
}
