import { CheckIcon, ArrowRightIcon } from './icons'

export type StepState = 'complete' | 'active' | 'upcoming'

export interface Step {
  key: string
  label: string
  state: StepState
  /** Small caption under the label, e.g. "Active" / "Closed" / "Upcoming". */
  note: string
}

/**
 * An ordered row of state boxes. The round phase and the cycle's stages are the
 * same shape of information — where you are in a fixed sequence — so they render
 * through one component and read alike on the home screens.
 */
export default function StepRow({ steps }: { steps: Step[] }) {
  return (
    <ol className="flex flex-col gap-2.5 overflow-x-auto py-1 sm:flex-row sm:items-center sm:gap-2">
      {steps.map((step, i) => (
        <li key={step.key} className="flex min-w-[150px] flex-1 items-center gap-2 sm:min-w-max">
          <StepNode step={step} />
          {i < steps.length - 1 && (
            <span
              className="hidden select-none text-sm text-slate-300 sm:inline-block"
              aria-hidden
            >
              <ArrowRightIcon />
            </span>
          )}
        </li>
      ))}
    </ol>
  )
}

function StepNode({ step }: { step: Step }) {
  const isActive = step.state === 'active'
  const isComplete = step.state === 'complete'

  return (
    <div
      className={`flex-1 rounded-xl border p-3.5 transition-all ${
        isActive
          ? 'border-success-solid bg-success-solid shadow-xs'
          : isComplete
          ? 'border-success/30 bg-success-bg'
          : 'border-slate-200/80 bg-card'
      }`}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        {isActive ? (
          <span className="h-2 w-2 shrink-0 rounded-full bg-white" aria-hidden />
        ) : isComplete ? (
          <CheckIcon className="h-3.5 w-3.5 shrink-0 text-success" />
        ) : (
          <span
            className="h-2 w-2 shrink-0 rounded-full border border-slate-300"
            aria-hidden
          />
        )}
        <span
          className={`truncate text-xs font-semibold ${
            isActive ? 'text-white' : isComplete ? 'text-success-fg' : 'text-slate-500'
          }`}
        >
          {step.label}
        </span>
      </div>
      <div
        className={`mt-1 pl-3.5 text-xs ${
          isActive ? 'text-white/80' : isComplete ? 'text-success-fg/70' : 'text-slate-400'
        }`}
      >
        {step.note}
      </div>
    </div>
  )
}
