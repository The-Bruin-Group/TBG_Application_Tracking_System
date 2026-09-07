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

export function LiveRoundBanner({
  app,
  stage,
  onOpenQueue,
  onQueuePrev,
  onQueueNext,
  hasPrev,
  hasNext,
  groupNumber,
  groupCount,
  groupLabel,
  queuePosition,
  queueLength,
}: {
  app: Application
  stage: Stage
  onOpenQueue: () => void
  onQueuePrev: () => void
  onQueueNext: () => void
  hasPrev: boolean
  hasNext: boolean
  groupNumber: number
  groupCount: number
  /** The real group's name. Falls back to its position when absent. */
  groupLabel?: string | null
  queuePosition: number
  queueLength: number
}) {
  const isFinal = stage === 'final_round'

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl bg-bruin-800 px-6 py-4 text-white">
      <CandidateIdentity app={app} size="sm" />

      <div className="ml-auto flex items-center gap-2">
        <NavArrows
          onPrev={onQueuePrev}
          onNext={onQueueNext}
          hasPrev={hasPrev}
          hasNext={hasNext}
        />
        {isFinal ? (
          <button
            type="button"
            onClick={onOpenQueue}
            className="flex items-center gap-1.5 rounded-lg border border-white/25 px-3.5 py-1.5 text-sm font-medium text-white transition-colors hover:bg-white/10"
          >
            <span>Candidates</span>
            <span className="rounded bg-white/20 px-1.5 py-0.5 text-xs font-semibold text-bruin-100">
              {queuePosition} / {queueLength}
            </span>
          </button>
        ) : groupCount > 0 ? (
          <button
            type="button"
            onClick={onOpenQueue}
            className="rounded-lg border border-white/25 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-white/10"
          >
            {groupLabel ?? `Group ${groupNumber}`}
            <span className="ml-1.5 text-bruin-200">/ {groupCount}</span>
          </button>
        ) : null}
      </div>
    </div>
  )
}
