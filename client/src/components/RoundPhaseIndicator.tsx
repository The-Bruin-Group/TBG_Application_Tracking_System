import type { RoundPhase } from '../types'
import { ROUND_PHASE_LABELS } from '../types'
import StepRow, { type Step } from './StepRow'

const PHASES: RoundPhase[] = ['setup', 'grading', 'deliberation', 'closed']

const NOTES = { complete: 'Done', active: 'Active', upcoming: 'Upcoming' } as const

/** The four workflow phases of a round. Labelled and boxed by RoundTimeline. */
export default function RoundPhaseIndicator({ phase }: { phase: RoundPhase }) {
  const currentIndex = PHASES.indexOf(phase)

  const steps: Step[] = PHASES.map((p, i) => {
    const state = i < currentIndex ? 'complete' : i === currentIndex ? 'active' : 'upcoming'
    return { key: p, label: ROUND_PHASE_LABELS[p], state, note: NOTES[state] }
  })

  return <StepRow steps={steps} />
}
