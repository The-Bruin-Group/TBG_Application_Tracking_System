import type { GradeCohort, Stage } from '../../types'
import { GRADE_COHORT_LABELS, STAGE_LABELS } from '../../types'
import { COHORT_ORDER } from '../../lib/rosterFilters'
import { Card } from '../ui'
import { XIcon } from '../icons'

export function MetricCard({
  label,
  value,
  subtext,
  tone = 'default',
}: {
  label: string
  value: number
  subtext?: string
  tone?: 'default' | 'success' | 'danger' | 'warn'
}) {
  const toneClasses = {
    default: 'text-slate-900',
    success: 'text-success-fg',
    danger: 'text-danger-fg',
    warn: 'text-warning-fg',
  }

  return (
    <div className="rounded-xl border border-slate-200/80 bg-white p-2.5 shadow-2xs">
      <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 truncate">
        {label}
      </div>
      <div className={`mt-0.5 tabular text-xl font-bold ${toneClasses[tone]}`}>
        {value}
      </div>
      {subtext && <div className="mt-0.5 text-[10px] text-slate-400 truncate">{subtext}</div>}
    </div>
  )
}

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
  nextCohortStage,
  onClose,
}: {
  currentStage: Stage
  metrics: DeliberationMetricsData
  /** Headcount per grade, after the roster's search and decision filters. */
  cohortCounts: Record<GradeCohort, number> & { total: number }
  /** Whether a search or decision filter is narrowing those counts. */
  filtersActive: boolean
  isFinalStage: boolean
  nextCohortStage?: Stage | null
  onClose?: () => void
}) {
  return (
    <Card className="flex h-full flex-col overflow-hidden">
      {/* Panel Header */}
      <div className="border-b border-slate-200 bg-slate-50/70 p-3.5">
        <div className="flex items-center justify-between">
          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
            Deliberation Numbers
          </div>
          {onClose && (
            <button
              onClick={onClose}
              className="rounded-md p-1 text-slate-400 hover:bg-slate-200/60 hover:text-slate-700 cursor-pointer transition -mr-1"
              title="Close numbers panel"
              aria-label="Close numbers panel"
            >
              <XIcon className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <div className="mt-1 flex items-center justify-between gap-1">
          <span className="text-xs font-semibold text-slate-800 truncate">
            {currentStage === 'group_showcase' ? 'Showcase & Final' : STAGE_LABELS[currentStage]}
          </span>
          {nextCohortStage && !isFinalStage && (
            <span className="rounded-full bg-slate-200/70 px-1.5 py-0.5 text-[9px] font-medium text-slate-600 shrink-0">
              Next: {STAGE_LABELS[nextCohortStage]}
            </span>
          )}
        </div>
      </div>

      {/* Numbers Content */}
      <div className="flex-1 space-y-3.5 overflow-y-auto p-3">
        {/* Core Metric Tiles */}
        <div className="flex flex-col gap-2">
          <MetricCard label="In Stage" value={metrics.total} />
          <MetricCard
            label={isFinalStage ? 'Accepted' : 'Advancing'}
            value={metrics.advancing}
            tone="success"
          />
          <MetricCard
            label="Undecided"
            value={metrics.undecided}
            tone="warn"
          />
          <MetricCard
            label="Not Selected"
            value={metrics.rejected}
            tone="danger"
          />
        </div>

        <GradeBreakdown counts={cohortCounts} filtersActive={filtersActive} />

        {/* Meeting Navigation Tips */}
        <div className="rounded-xl border border-bruin-100 bg-bruin-50/60 p-2.5 text-[11px] text-bruin-800 leading-relaxed">
          <div className="font-semibold text-bruin-900 text-[11px]">Shortcuts</div>
          <p className="mt-1 text-bruin-700 text-[10px]">
            Use <kbd className="rounded border border-slate-300 bg-white px-1 py-0.5 font-mono text-[9px] text-slate-800 shadow-2xs">↓</kbd> / <kbd className="rounded border border-slate-300 bg-white px-1 py-0.5 font-mono text-[9px] text-slate-800 shadow-2xs">↑</kbd> or <kbd className="rounded border border-slate-300 bg-white px-1 py-0.5 font-mono text-[9px] text-slate-800 shadow-2xs">j</kbd> / <kbd className="rounded border border-slate-300 bg-white px-1 py-0.5 font-mono text-[9px] text-slate-800 shadow-2xs">k</kbd> to cycle candidates.
          </p>
        </div>
      </div>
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
    <div className="rounded-xl border border-slate-200/80 bg-white p-2.5 shadow-2xs">
      <div className="flex items-baseline justify-between gap-2">
        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">By grade</div>
        <div className="text-[10px] text-slate-400 tabular">
          {counts.total} {filtersActive ? 'matching' : 'total'}
        </div>
      </div>
      <ul className="mt-2 space-y-1.5">
        {COHORT_ORDER.map((cohort) => {
          const n = counts[cohort]
          const pct = counts.total > 0 ? (n / counts.total) * 100 : 0
          return (
            <li key={cohort} className={n === 0 ? 'opacity-50' : undefined}>
              <div className="flex items-baseline justify-between gap-2 text-[11px]">
                <span className="truncate text-slate-700">{GRADE_COHORT_LABELS[cohort]}</span>
                <span className="tabular font-semibold text-slate-900">{n}</span>
              </div>
              <div className="mt-0.5 h-1 rounded-full bg-slate-100" aria-hidden>
                <div className="h-1 rounded-full bg-bruin-800" style={{ width: `${pct}%` }} />
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
