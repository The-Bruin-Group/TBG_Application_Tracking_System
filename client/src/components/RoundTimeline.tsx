import type { ReactNode } from 'react'
import type { Cycle } from '../types'
import { COHORT_STAGES, roundLabel, stageState } from '../types'
import { formatDate } from './ui'
import RoundPhaseIndicator from './RoundPhaseIndicator'
import StepRow, { type Step } from './StepRow'

/** Sub-section label shared by the Phase and Cycle blocks so both read alike. */
const SUB_LABEL = 'text-[11px] font-bold uppercase tracking-wider text-slate-400'

/**
 * Where the club is: the phase within the current round, then the round within
 * the cycle. One box, one reading order. Admin and member home render the same
 * thing; admin additionally gets an `action` link out to the cycle controls.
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
  // The Decision round has nothing to grade or deliberate.
  const withPhase = showPhase && cycle.current_stage !== 'decision'
  // `stageState` calls a future stage 'draft'; the step row calls it 'upcoming'.
  const stageSteps: Step[] = COHORT_STAGES.map((stage) => {
    const state = stageState(stage, cycle.current_stage)
    return state === 'complete'
      ? { key: stage, label: roundLabel(stage), state, note: 'Closed' }
      : state === 'active'
      ? { key: stage, label: roundLabel(stage), state, note: 'Active' }
      : { key: stage, label: roundLabel(stage), state: 'upcoming', note: 'Upcoming' }
  })

  return (
    <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-sm">
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div className="text-sm font-semibold text-slate-900">
            {roundLabel(cycle.current_stage)}
            {cycle.round_ends_at && (
              <span className="ml-2 font-normal text-slate-500">
                Ends {formatDate(cycle.round_ends_at)}
              </span>
            )}
          </div>
          {action && <div>{action}</div>}
        </div>

        {/* Phase within the round, then the round within the cycle. */}
        {withPhase && (
          <div className="space-y-2">
            <div className={SUB_LABEL}>Phase</div>
            <RoundPhaseIndicator phase={cycle.current_phase} />
          </div>
        )}

        <div className={`space-y-2 ${withPhase ? 'border-t border-slate-100 pt-5' : ''}`}>
          <div className={SUB_LABEL}>Cycle</div>
          <StepRow steps={stageSteps} />
        </div>
      </div>
    </div>
  )
}
