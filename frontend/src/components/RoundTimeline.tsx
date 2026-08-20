import type { ReactNode } from 'react'
import type { Cycle, Stage } from '../types'
import { STAGE_LABELS, STAGE_ORDER, stageState } from '../types'
import { formatDate } from './ui'

/**
 * Horizontal read of the whole cycle: every round in order, with the active one
 * marked "you are here". Shared by the admin and member home screens so both see
 * the club at the same place. `action` renders inside the box (e.g. the admin's
 * "Manage cycle" link) so it stays tied to the timeline it acts on.
 */
export default function RoundTimeline({
  cycle,
  action,
}: {
  cycle: Cycle
  action?: ReactNode
}) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="rounded-lg bg-bruin-50 px-4 py-3 ring-1 ring-inset ring-bruin-100">
        <div className="text-sm font-semibold text-bruin-800">
          Currently in {STAGE_LABELS[cycle.current_stage]}
        </div>
        <p className="mt-0.5 text-xs text-bruin-700/80">
          Grading and deliberation run against this round
          {cycle.round_ends_at && <> · ends {formatDate(cycle.round_ends_at)}</>}.
        </p>
      </div>

      <ol className="mt-4 flex items-stretch gap-2 overflow-x-auto">
        {STAGE_ORDER.map((stage, i) => (
          <li key={stage} className="flex min-w-34 flex-1 items-center gap-2">
            <TimelineNode stage={stage} current={cycle.current_stage} />
            {i < STAGE_ORDER.length - 1 && (
              <span
                className={`hidden h-px flex-1 sm:block ${
                  stageState(STAGE_ORDER[i + 1], cycle.current_stage) === 'draft'
                    ? 'bg-slate-200'
                    : 'bg-bruin-300'
                }`}
                aria-hidden
              />
            )}
          </li>
        ))}
      </ol>

      {action && <div className="mt-4 flex justify-end">{action}</div>}
    </div>
  )
}

function TimelineNode({ stage, current }: { stage: Stage; current: Stage }) {
  const state = stageState(stage, current)
  const box = {
    complete: 'border-slate-200 bg-slate-50 text-slate-500',
    active: 'border-bruin-500 bg-white text-bruin-800 ring-1 ring-bruin-500',
    draft: 'border-slate-200 bg-white text-slate-500',
  }[state]

  const dot = {
    complete: 'bg-emerald-500',
    active: 'bg-bruin-600',
    draft: 'bg-slate-300',
  }[state]

  return (
    <div className={`flex-1 rounded-lg border px-3 py-2.5 ${box}`}>
      <div className="flex items-center gap-2">
        <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} aria-hidden />
        <span className="truncate text-sm font-medium">{STAGE_LABELS[stage]}</span>
      </div>
      <div className="mt-0.5 pl-4 text-[11px]">
        {state === 'active' ? (
          <span className="font-bold uppercase tracking-wide text-bruin-600">
            You are here
          </span>
        ) : (
          <span className="capitalize text-current opacity-70">{state}</span>
        )}
      </div>
    </div>
  )
}
