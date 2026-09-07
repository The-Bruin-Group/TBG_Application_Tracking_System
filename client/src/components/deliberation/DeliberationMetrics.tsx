import type { GradeCohort, Stage } from '../../types'
import { GRADE_COHORT_LABELS, STAGE_LABELS } from '../../types'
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
  targetClassSize?: number
}

export interface CohortStat {
  cohort: GradeCohort
  total: number
  advancing: number
}

export function DeliberationStatsPanel({
  currentStage,
  metrics,
  isFinalStage,
  nextCohortStage,
  cohortStats = [],
  onClose,
}: {
  currentStage: Stage
  metrics: DeliberationMetricsData
  isFinalStage: boolean
  nextCohortStage?: Stage | null
  cohortStats?: CohortStat[]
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
        <div className="grid grid-cols-2 gap-2">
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

        {/* Cohort Breakdown */}
        {cohortStats.length > 0 && (
          <div className="space-y-1.5 pt-1 border-t border-slate-100">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
              Cohort Breakdown
            </div>
            <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
              {cohortStats.map(({ cohort, total, advancing }) => (
                <div
                  key={cohort}
                  className="flex items-center justify-between px-2.5 py-1.5 text-xs"
                >
                  <span className="font-medium text-slate-700 text-[11px] truncate">
                    {GRADE_COHORT_LABELS[cohort]}
                  </span>
                  <div className="flex items-center gap-1 shrink-0 text-[11px]">
                    <span className="tabular font-semibold text-success-fg">
                      {advancing} adv
                    </span>
                    <span className="text-slate-300">/</span>
                    <span className="tabular text-slate-500">
                      {total}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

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

