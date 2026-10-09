import type { Application, Stage } from '../../types'

export function ChevronIcon({ dir }: { dir: 'left' | 'right' }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-4 w-4"
      aria-hidden
    >
      <path d={dir === 'left' ? 'M15 18l-6-6 6-6' : 'M9 18l6-6-6-6'} />
    </svg>
  )
}

export function NavArrows({
  onPrev,
  onNext,
  hasPrev,
  hasNext,
}: {
  onPrev: () => void
  onNext: () => void
  hasPrev: boolean
  hasNext: boolean
}) {
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        onClick={onPrev}
        disabled={!hasPrev}
        aria-label="Previous applicant"
        className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/25 text-white transition-colors hover:bg-white/10 disabled:opacity-40 disabled:hover:bg-transparent"
      >
        <ChevronIcon dir="left" />
      </button>
      <button
        type="button"
        onClick={onNext}
        disabled={!hasNext}
        aria-label="Next applicant"
        className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/25 text-white transition-colors hover:bg-white/10 disabled:opacity-40 disabled:hover:bg-transparent"
      >
        <ChevronIcon dir="right" />
      </button>
    </div>
  )
}

export function CandidateIdentity({ app, size = 'lg' }: { app: Application; size?: 'lg' | 'sm' }) {
  const lg = size === 'lg'
  const initials = (app.full_name || 'Candidate')
    .split(' ')
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
  const meta = [
    app.major,
    `Class of ${app.grad_year}`,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div className={`flex min-w-0 items-center gap-3 ${lg ? 'flex-1' : ''}`}>
      <span
        className={`flex shrink-0 items-center justify-center rounded-full bg-white/15 font-semibold ${
          lg ? 'h-14 w-14 text-lg' : 'h-10 w-10 text-sm'
        }`}
      >
        {initials}
      </span>
      <div className="min-w-0">
        <h1 className={`font-display font-semibold tracking-tight ${lg ? 'text-2xl' : 'text-xl'}`}>
          {app.full_name}
        </h1>
        <p className="truncate text-sm text-bruin-100">{meta}</p>
      </div>
    </div>
  )
}

export function isLiveRound(stage: Stage | null): boolean {
  return stage === 'coffee_chat' || stage === 'group_showcase' || stage === 'final_round'
}

/** The bar's buttons, which all share one shape. */
const BAR_BUTTON =
  'shrink-0 rounded-lg border border-white/25 px-3.5 py-1.5 text-sm font-medium text-white transition-colors hover:bg-white/10'

/**
 * The final round's candidate bar, at the top of the grading pane: the
 * candidate's name and face at full size, and "Pick Candidate" to open the
 * list. No prev/next arrows — graders move with the list or "Submit & next",
 * which already goes to the next ungraded candidate — and no count.
 *
 * Guidelines and Rubric sit to the left of Pick Candidate: they are read before
 * and during the interview, where Pick Candidate ends it, so the group runs in
 * the order the grader uses it. Both are optional, because only the final round
 * has this material — a round without it gets the bar it had before.
 */
export function FinalRoundBar({
  app,
  onPick,
  onOpenGuidelines,
  onOpenRubric,
}: {
  app: Application
  onPick: () => void
  onOpenGuidelines?: () => void
  onOpenRubric?: () => void
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl bg-bruin-800 px-6 py-4 text-white">
      <CandidateIdentity app={app} size="sm" />

      <div className="ml-auto flex flex-wrap items-center gap-2">
        {onOpenGuidelines && (
          <button type="button" onClick={onOpenGuidelines} className={BAR_BUTTON}>
            Guidelines
          </button>
        )}
        {onOpenRubric && (
          <button type="button" onClick={onOpenRubric} className={BAR_BUTTON}>
            Rubric
          </button>
        )}
        <button type="button" onClick={onPick} className={BAR_BUTTON}>
          Pick Candidate
        </button>
      </div>
    </div>
  )
}
