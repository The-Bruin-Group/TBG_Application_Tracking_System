import type { Stage } from '../../types'
import { STAGE_LABELS } from '../../types'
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
    <Card className="px-4 py-3">
      <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
        {label}
      </div>
      <div className={`mt-1 tabular text-2xl font-bold ${toneClasses[tone]}`}>
        {value}
      </div>
      {subtext && <div className="mt-0.5 text-[11px] text-slate-400">{subtext}</div>}
    </Card>
  )
}

export function DeliberationHeader({
  currentStage,
  onStageChange,
  metrics,
  isFinalStage,
  nextCohortStage,
}: {
  currentStage: Stage
  onStageChange: (stage: Stage) => void
  metrics: {
    total: number
    advancing: number
    rejected: number
    undecided: number
    targetClassSize?: number
  }
  isFinalStage: boolean
  nextCohortStage?: Stage | null
}) {
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-4 border border-slate-200/80 bg-white px-6 py-4 rounded-2xl shadow-sm">
        <div className="flex flex-wrap items-center gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="font-display text-xl font-bold tracking-tight text-slate-900">
                Deliberation Room
              </h1>
            </div>
            <p className="text-xs text-slate-500">
              Live ranking, candidate review calibration, and batch cohort advancement
            </p>
          </div>
        </div>

        {/* Stage Selector Tabs */}
        <div className="flex items-center rounded-xl bg-slate-100 p-1 border border-slate-200/60">
          <button
            onClick={() => onStageChange('application')}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
              currentStage === 'application'
                ? 'bg-bruin-800 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            1. Application Review
          </button>
          <button
            onClick={() => onStageChange('coffee_chat')}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
              currentStage === 'coffee_chat'
                ? 'bg-bruin-800 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            2. Coffee Chats
          </button>
          <button
            onClick={() => onStageChange('group_showcase')}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
              currentStage === 'group_showcase'
                ? 'bg-bruin-800 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            3. Showcase & Final Round
          </button>
        </div>
      </div>

      {/* Metrics Bar */}
      <div className="grid shrink-0 grid-cols-2 gap-3 sm:grid-cols-4">
        <MetricCard label="Total In Stage" value={metrics.total} />
        <MetricCard
          label={isFinalStage ? 'Accepted / Selected' : 'Advancing'}
          value={metrics.advancing}
          subtext={
            isFinalStage
              ? `Target class: ${metrics.targetClassSize}`
              : nextCohortStage
              ? `Moving to ${STAGE_LABELS[nextCohortStage]}`
              : undefined
          }
          tone="success"
        />
        <MetricCard
          label="Not Selected"
          value={metrics.rejected}
          tone="danger"
        />
        <MetricCard
          label="Undecided / Remaining"
          value={metrics.undecided}
          tone="warn"
        />
      </div>
    </>
  )
}
