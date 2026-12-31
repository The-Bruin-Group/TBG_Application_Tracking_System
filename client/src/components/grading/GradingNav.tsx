import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Application } from '../../types'
import { Avatar, Button, Card } from '../ui'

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
          lg ? 'h-14 w-14 text-xl' : 'h-10 w-10 text-sm'
        }`}
      >
        {initials}
      </span>
      <div className="min-w-0">
        <h1 className={`font-semibold tracking-tight ${lg ? 'text-2xl' : 'text-xl'}`}>
          {app.full_name}
        </h1>
        <p className="truncate text-sm text-bruin-100">{meta}</p>
      </div>
    </div>
  )
}

/**
 * Who is being interviewed, and the panels a grader opens around them:
 * Guidelines and Rubric before and during, Pick Candidate after. Each slides
 * over the page. No prev/next arrows or count: graders move with the list or
 * "Submit & next", which already goes to the next ungraded candidate.
 *
 * The buttons belong to the page's heading, which the screen above draws, so
 * they go in its `actionsSlot`; without one they stay on the card.
 */
export function FinalRoundBar({
  app,
  onPick,
  onOpenGuidelines,
  onOpenRubric,
  actionsSlot,
  children,
}: {
  app: Application
  onPick: () => void
  onOpenGuidelines?: () => void
  onOpenRubric?: () => void
  actionsSlot?: HTMLElement | null
  /** What else sits on the card, like the resume button. */
  children?: ReactNode
}) {
  const actions = (
    <div className="flex flex-wrap items-center gap-2">
      {onOpenGuidelines && (
        <Button variant="ghost" onClick={onOpenGuidelines}>
          Guidelines
        </Button>
      )}
      {onOpenRubric && (
        <Button variant="ghost" onClick={onOpenRubric}>
          Rubric
        </Button>
      )}
      <Button variant="secondary" onClick={onPick}>
        Pick Candidate
      </Button>
    </div>
  )
  return (
    <>
      {actionsSlot && createPortal(actions, actionsSlot)}
      <Card className="flex flex-wrap items-center justify-between gap-4 px-7 py-6">
        <div className="flex min-w-0 items-center gap-4">
          <Avatar name={app.full_name} size="lg" headshotUrl={app.headshot_thumb_url} />
          <div className="min-w-0">
            <h2 className="text-xl font-semibold text-slate-900">{app.full_name}</h2>
            <p className="text-sm text-slate-700">
              {[app.major, `Class of ${app.grad_year}`].filter(Boolean).join(' · ')}
            </p>
          </div>
        </div>
        {children}
        {!actionsSlot && actions}
      </Card>
    </>
  )
}
