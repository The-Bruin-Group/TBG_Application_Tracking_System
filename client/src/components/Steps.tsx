import type { ReactNode } from 'react'
import { COHORT_STAGES, ROUND_PHASE_LABELS, roundLabel, stageState, type RoundPhase, type Stage } from '../types'
import { CheckIcon } from './icons'

export interface Step {
  key: string
  label: string
  state: 'complete' | 'active' | 'upcoming'
  /** A second line: a count, a date, or a link. */
  note?: ReactNode
  /** Makes the label a button that opens the step. */
  onOpen?: () => void
  /** More under the step, like the active round's phases. */
  children?: ReactNode
}

/**
 * Where something is in a fixed order, like the rounds of a season. Gold marks
 * the current step and nothing else. In a row it needs about 150px a step and
 * wraps under that; `vertical` is for a narrow column.
 */
export default function Steps({ steps, vertical = false }: { steps: Step[]; vertical?: boolean }) {
  return (
    <ol className={vertical ? 'flex flex-col gap-3.5' : 'flex flex-wrap items-start gap-y-3'}>
      {steps.map((step, i) => {
        const text = (
          <>
            <div className={step.state === 'active' ? 'font-semibold text-slate-900' : 'text-slate-700'}>
              {step.onOpen ? (
                <button type="button" onClick={step.onOpen} className="-my-2 cursor-pointer py-2 text-left hover:underline hover:underline-offset-4">
                  {step.label}
                </button>
              ) : (
                step.label
              )}
            </div>
            {step.note && <div className="text-xs text-slate-600">{step.note}</div>}
            {step.children}
          </>
        )
        return (
          <li
            key={step.key}
            aria-current={step.state === 'active' ? 'step' : undefined}
            className={`text-sm ${vertical ? 'flex gap-3' : 'min-w-0 flex-[1_1_150px]'}`}
          >
            {vertical ? (
              <>
                <Dot state={step.state} />
                <div className="min-w-0 flex-1 pt-0.5">{text}</div>
              </>
            ) : (
              <>
                <div className="flex items-center">
                  <Dot state={step.state} />
                  {i < steps.length - 1 && (
                    <span
                      aria-hidden
                      className={`mx-2.5 h-0.5 flex-1 ${step.state === 'complete' ? 'bg-bruin-500' : 'bg-slate-300'}`}
                    />
                  )}
                </div>
                <div className="mt-2 pr-2">{text}</div>
              </>
            )}
          </li>
        )
      })}
    </ol>
  )
}

function Dot({ state }: { state: Step['state'] }) {
  if (state === 'complete') {
    return (
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-selected text-white">
        <CheckIcon className="h-3.5 w-3.5" />
        <span className="sr-only">Done:</span>
      </span>
    )
  }
  return (
    <span
      aria-hidden
      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 ${
        state === 'active' ? 'border-gold-500' : 'border-slate-400'
      }`}
    >
      {state === 'active' && <span className="h-2.5 w-2.5 rounded-full bg-gold-500" />}
    </span>
  )
}

const PHASES: RoundPhase[] = ['setup', 'grading', 'deliberation', 'closed']
const phaseState = (phase: RoundPhase, current: RoundPhase) =>
  Math.sign(PHASES.indexOf(phase) - PHASES.indexOf(current))

/** The round's four phases as one strip, with the current one in gold. */
export function PhaseStrip({ phase }: { phase: RoundPhase }) {
  return (
    <ol aria-label="Phase" className="flex flex-wrap gap-2">
      {PHASES.map((p) => {
        const state = phaseState(p, phase)
        return (
          <li
            key={p}
            aria-current={state === 0 ? 'step' : undefined}
            className={`flex min-h-9 flex-[1_1_130px] items-center justify-center gap-1.5 rounded-lg px-3 text-sm ${
              state === 0
                ? 'bg-gold-200 font-semibold text-on-gold'
                : state < 0
                  ? 'bg-bruin-100 font-medium text-bruin-800'
                  : 'bg-slate-100 font-medium text-slate-600'
            }`}
          >
            {state < 0 && <CheckIcon className="h-3.5 w-3.5" />}
            {ROUND_PHASE_LABELS[p]}
          </li>
        )
      })}
    </ol>
  )
}

/** The same four phases as a short list, for under the round in a narrow column. */
export function PhaseList({ phase }: { phase: RoundPhase }) {
  return (
    <ol aria-label="Phase" className="mt-2 flex flex-col gap-1.5">
      {PHASES.map((p) => {
        const state = phaseState(p, phase)
        return (
          <li
            key={p}
            aria-current={state === 0 ? 'step' : undefined}
            className={`flex items-center gap-2 ${state === 0 ? 'font-semibold text-slate-900' : 'text-slate-600'}`}
          >
            <span aria-hidden className="flex h-3.5 w-3.5 shrink-0 items-center justify-center text-bruin-500">
              {state < 0 ? (
                <CheckIcon className="h-3.5 w-3.5" />
              ) : (
                <span className={`h-2 w-2 rounded-full ${state === 0 ? 'bg-gold-500' : 'bg-slate-300'}`} />
              )}
            </span>
            {ROUND_PHASE_LABELS[p]}
            {state === 0 && <span className="rounded-lg bg-gold-200 px-2 text-xs font-medium text-on-gold">Now</span>}
          </li>
        )
      })}
    </ol>
  )
}

/** The season's rounds, with where the cycle is now. */
export const seasonSteps = (current: Stage, extra: (stage: Stage, state: Step['state']) => Partial<Step> = () => ({})) =>
  COHORT_STAGES.map((stage): Step => {
    const now = stageState(stage, current)
    const state = now === 'draft' ? 'upcoming' : now
    return { key: stage, label: roundLabel(stage), state, ...extra(stage, state) }
  })
