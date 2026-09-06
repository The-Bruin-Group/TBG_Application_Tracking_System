import type { RoundPhase } from '../types'
import { ROUND_PHASE_LABELS } from '../types'
import { CheckIcon } from './icons'

const PHASES: RoundPhase[] = ['setup', 'grading', 'deliberation', 'closed']

export default function RoundPhaseIndicator({
  phase,
  variant = 'card',
  className = '',
  description,
}: {
  phase: RoundPhase
  variant?: 'card' | 'embedded'
  className?: string
  description?: string
}) {
  const content = (
    <div className={`flex flex-col sm:flex-row sm:items-center gap-4 ${className}`}>
      <div className="sm:w-1/4">
        <h3 className="text-sm font-bold text-slate-900">Round Phase</h3>
        <p className="text-xs text-slate-500">{description || 'Current status of the round'}</p>
      </div>
      
      <ol className="flex flex-1 items-center justify-between w-full">
        {PHASES.map((p, index) => {
          const currentIndex = PHASES.indexOf(phase)
          const pIndex = PHASES.indexOf(p)
          const isPast = pIndex < currentIndex
          const isCurrent = pIndex === currentIndex
          
          return (
            <li key={p} className={`flex items-center ${index < PHASES.length - 1 ? 'flex-1' : ''}`}>
              <div className="flex flex-col items-center gap-1.5">
                <div 
                  className={`flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-bold ${
                    isCurrent 
                      ? 'bg-emerald-600 text-white ring-4 ring-emerald-100 shadow-xs' 
                      : isPast
                        ? 'bg-emerald-100 text-emerald-700'
                        : 'bg-slate-100 text-slate-400'
                  }`}
                >
                  {isPast ? <CheckIcon className="h-3 w-3" /> : index + 1}
                </div>
                <span className={`text-[10px] uppercase tracking-wider ${
                  isCurrent ? 'font-bold text-emerald-800' : isPast ? 'font-semibold text-slate-600' : 'font-semibold text-slate-400'
                }`}>
                  {ROUND_PHASE_LABELS[p]}
                </span>
              </div>
              {index < PHASES.length - 1 && (
                <div className={`mx-2 sm:mx-4 h-px flex-1 ${isPast ? 'bg-emerald-200' : 'bg-slate-200'}`} />
              )}
            </li>
          )
        })}
      </ol>
    </div>
  )

  if (variant === 'embedded') {
    return content
  }

  return (
    <div className="mb-4 flex flex-col sm:flex-row sm:items-center rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm gap-4">
      {content}
    </div>
  )
}

