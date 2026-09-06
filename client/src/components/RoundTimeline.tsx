import type { ReactNode } from 'react'
import type { Cycle, Stage } from '../types'
import { STAGE_LABELS, STAGE_ORDER, stageState } from '../types'
import { formatDate } from './ui'
import { ArrowRightIcon, CheckIcon } from './icons'
import RoundPhaseIndicator from './RoundPhaseIndicator'

/**
 * Horizontal read of the whole cycle: every round in order, with the active one
 * marked "you are here". Can also embed the current Round Phase within the same unified box.
 * Shared by the admin and member home screens so both see the club at the same place.
 */
export default function RoundTimeline({
  cycle,
  action,
  showPhase = false,
}: {
  cycle: Cycle
  action?: ReactNode
  showPhase?: boolean
}) {
  return (
    <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-sm">
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <div className="text-sm font-semibold text-slate-900">
              Currently in {STAGE_LABELS[cycle.current_stage]}
            </div>
            <p className="text-xs text-slate-500">
              Evaluations and candidate progression active for this stage
              {cycle.round_ends_at && <> · Ends {formatDate(cycle.round_ends_at)}</>}.
            </p>
          </div>
          {action && <div>{action}</div>}
        </div>

        {/* 1. Round Phase (on top) */}
        {showPhase && (
          <div>
            <RoundPhaseIndicator
              phase={cycle.current_phase}
              variant="embedded"
              description={`Current workflow status for ${STAGE_LABELS[cycle.current_stage]}`}
            />
          </div>
        )}

        {/* 2. Cycle Progression (below Round Phase) */}
        <div className={`space-y-2 ${showPhase ? 'border-t border-slate-100 pt-5' : ''}`}>
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
            Cycle Progression
          </div>
          <ol className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-2 overflow-x-auto py-1">
            {STAGE_ORDER.map((stage, i) => (
              <li key={stage} className="flex min-w-[150px] flex-1 items-center gap-2">
                <TimelineNode stage={stage} current={cycle.current_stage} />
                {i < STAGE_ORDER.length - 1 && (
                  <span className="hidden text-slate-300 sm:inline-block select-none text-sm" aria-hidden>
                    <ArrowRightIcon />
                  </span>
                )}
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  )
}

function TimelineNode({ stage, current }: { stage: Stage; current: Stage }) {
  const state = stageState(stage, current)
  const isCurrent = state === 'active'
  const isComplete = state === 'complete'

  return (
    <div
      className={`flex-1 rounded-xl border p-3.5 transition-all ${
        isCurrent
          ? 'border-emerald-600/80 bg-emerald-50/40 shadow-xs ring-1 ring-emerald-500/20'
          : isComplete
          ? 'border-slate-200 bg-white text-slate-700'
          : 'border-slate-200/80 bg-white text-slate-400'
      }`}
    >
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5 min-w-0">
          {isCurrent ? (
            <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-600" aria-hidden />
          ) : isComplete ? (
            <CheckIcon className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
          ) : (
            <span className="h-2 w-2 shrink-0 rounded-full border border-slate-300" aria-hidden />
          )}
          <span
            className={`truncate text-xs font-semibold ${
              isCurrent ? 'text-slate-900' : 'text-slate-700'
            }`}
          >
            {STAGE_LABELS[stage]}
          </span>
        </div>
        {isCurrent && (
          <span className="shrink-0 rounded-full bg-emerald-600/10 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-emerald-700 border border-emerald-600/20">
            You are here
          </span>
        )}
      </div>
      <div className="mt-1 text-[11px] text-slate-400 capitalize pl-3.5">
        {isCurrent ? 'Active' : isComplete ? 'Closed' : 'Upcoming'}
      </div>
    </div>
  )
}
