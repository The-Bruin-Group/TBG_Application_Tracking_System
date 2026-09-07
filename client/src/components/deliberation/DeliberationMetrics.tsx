import type { GradeCohort, Stage } from '../../types'
import { GRADE_COHORT_LABELS, STAGE_LABELS } from '../../types'
import { Card } from '../ui'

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
    <div className="rounded-xl border border-slate-200/80 bg-white p-3 shadow-2xs">
      <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
        {label}
      </div>
      <div className={`mt-1 tabular text-2xl font-bold ${toneClasses[tone]}`}>
        {value}
      </div>
      {subtext && <div className="mt-0.5 text-[11px] text-slate-400">{subtext}</div>}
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
}: {
  currentStage: Stage
  metrics: DeliberationMetricsData
  isFinalStage: boolean
  nextCohortStage?: Stage | null
  cohortStats?: CohortStat[]
}) {
  const targetSize = metrics.targetClassSize ?? 12
  const fillPercentage = Math.round((metrics.advancing / (targetSize || 1)) * 100)

  return (
    <Card className="flex h-full flex-col overflow-hidden">
      {/* Panel Header */}
      <div className="border-b border-slate-200 bg-slate-50/70 p-4">
        <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
          Deliberation Numbers
        </div>
        <div className="mt-1 flex items-center justify-between">
          <span className="text-sm font-semibold text-slate-800">
            {currentStage === 'group_showcase' ? 'Showcase & Final Round' : STAGE_LABELS[currentStage]}
          </span>
          {nextCohortStage && !isFinalStage && (
            <span className="rounded-full bg-slate-200/70 px-2 py-0.5 text-[10px] font-medium text-slate-600">
              Next: {STAGE_LABELS[nextCohortStage]}
            </span>
          )}
        </div>
      </div>

      {/* Numbers Content */}
      <div className="flex-1 space-y-4 overflow-y-auto p-4">
        {/* Core Metric Tiles */}
        <div className="grid grid-cols-2 gap-2.5">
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

        {/* Target Class Progress */}
        <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-3.5 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-700">
              {isFinalStage ? 'Target Class Goal' : 'Advancement Target'}
            </span>
            <span className="tabular font-bold text-bruin-900">
              {metrics.advancing} / {targetSize}
            </span>
          </div>

          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
            <div
              className={`h-full transition-all duration-300 ${
                metrics.advancing >= targetSize ? 'bg-success' : 'bg-bruin-600'
              }`}
              style={{
                width: `${Math.min(100, fillPercentage)}%`,
              }}
            />
          </div>

          <div className="flex items-center justify-between text-[11px] text-slate-500">
            <span>{fillPercentage}% to target</span>
            {metrics.advancing > targetSize && (
              <span className="font-semibold text-amber-600">
                +{metrics.advancing - targetSize} over target
              </span>
            )}
          </div>
        </div>

        {/* Cohort Breakdown */}
        {cohortStats.length > 0 && (
          <div className="space-y-2 pt-1 border-t border-slate-100">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Cohort Breakdown
            </div>
            <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
              {cohortStats.map(({ cohort, total, advancing }) => (
                <div
                  key={cohort}
                  className="flex items-center justify-between px-3 py-2 text-xs"
                >
                  <span className="font-medium text-slate-700">
                    {GRADE_COHORT_LABELS[cohort]}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <span className="tabular font-semibold text-success-fg">
                      {advancing} adv
                    </span>
                    <span className="text-slate-300">/</span>
                    <span className="tabular text-slate-500">
                      {total} total
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Meeting Navigation Tips */}
        <div className="rounded-xl border border-bruin-100 bg-bruin-50/60 p-3 text-[11px] text-bruin-800 leading-relaxed">
          <div className="font-semibold text-bruin-900">Keyboard Shortcuts</div>
          <p className="mt-1 text-bruin-700">
            Use <kbd className="rounded border border-slate-300 bg-white px-1 py-0.5 font-mono text-[10px] text-slate-800 shadow-2xs">↓</kbd> / <kbd className="rounded border border-slate-300 bg-white px-1 py-0.5 font-mono text-[10px] text-slate-800 shadow-2xs">↑</kbd> or <kbd className="rounded border border-slate-300 bg-white px-1 py-0.5 font-mono text-[10px] text-slate-800 shadow-2xs">j</kbd> / <kbd className="rounded border border-slate-300 bg-white px-1 py-0.5 font-mono text-[10px] text-slate-800 shadow-2xs">k</kbd> to rapidly navigate through candidates.
          </p>
        </div>
      </div>
    </Card>
  )
}

