import type { GradeCohort, Stage } from '../../types'
import { GRADE_COHORT_LABELS, roundLabel } from '../../types'
import { COHORT_ORDER } from '../../lib/rosterFilters'
import { Card, Meter } from '../ui'
import { XIcon } from '../icons'

export interface DeliberationMetricsData {
  total: number
  advancing: number
  rejected: number
  undecided: number
}

export function DeliberationStatsPanel({
  currentStage,
  metrics,
  cohortCounts,
  filtersActive,
  isFinalStage,
  onClose,
}: {
  currentStage: Stage
  metrics: DeliberationMetricsData
  /** Headcount per grade, after the roster's search and decision filters. */
  cohortCounts: Record<GradeCohort, number> & { total: number }
  /** Whether a search or decision filter is narrowing those counts. */
  filtersActive: boolean
  isFinalStage: boolean
  onClose: () => void
}) {
  return (
    <Card className="p-5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-slate-900">Numbers</h3>
          <p className="text-sm text-slate-600">{roundLabel(currentStage)}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="-mt-1.5 -mr-2 rounded-full p-2.5 text-slate-600 hover:bg-slate-100"
          title="Close numbers panel"
          aria-label="Close numbers panel"
        >
          <XIcon className="h-4 w-4" />
        </button>
      </div>
      <dl className="mt-1 divide-y divide-slate-100">
        {[
          ['In stage', metrics.total],
          [isFinalStage ? 'Accepted' : 'Advancing', metrics.advancing],
          ['Undecided', metrics.undecided],
          ['Not selected', metrics.rejected],
        ].map(([label, n]) => (
          <div key={label} className="flex items-center justify-between py-3 text-sm text-slate-700">
            <dt>{label}</dt>
            <dd className="tabular text-xl font-semibold text-slate-900">{n}</dd>
          </div>
        ))}
      </dl>
      <GradeBreakdown counts={cohortCounts} filtersActive={filtersActive} />
    </Card>
  )
}

/**
 * Headcount per grade, as a list of bars.
 *
 * Counts follow the roster's search and decision filters but not its cohort
 * filter — the same numbers the cohort dropdown shows, for the same reason:
 * counting after the cohort filter would zero every grade but the one picked.
 * So "Undecided" + this panel answers "how many undecided juniors are left?"
 * without touching the dropdown.
 *
 * Bars are scaled to the total, not to the largest grade, so their lengths
 * read as shares of the room and add up to the whole.
 */
function GradeBreakdown({
  counts,
  filtersActive,
}: {
  counts: Record<GradeCohort, number> & { total: number }
  filtersActive: boolean
}) {
  return (
    <div className="mt-4">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-base font-semibold text-slate-900">By grade</h3>
        <span className="tabular text-xs text-slate-600">
          {counts.total} {filtersActive ? 'matching' : 'total'}
        </span>
      </div>
      <ul className="mt-2.5 space-y-3">
        {COHORT_ORDER.map((cohort) => (
          <li key={cohort} className="text-sm">
            <div className="mb-1.5 flex items-baseline justify-between gap-2">
              <span className="truncate text-slate-700">{GRADE_COHORT_LABELS[cohort]}</span>
              <span className="tabular font-semibold text-slate-900">{counts[cohort]}</span>
            </div>
            <Meter value={counts[cohort]} total={counts.total} label={`${counts[cohort]} of ${counts.total}`} />
          </li>
        ))}
      </ul>
    </div>
  )
}
