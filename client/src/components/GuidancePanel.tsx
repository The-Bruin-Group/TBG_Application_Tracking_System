import type { ReactNode } from 'react'
import { Drawer } from './ui'

/**
 * The pieces shared by every guidance slide-over: the application rubric on the
 * compare screen, and the final round's guidelines and rubric on the grading
 * screen.
 *
 * These lived inside ApplicationCompare.tsx while there was only one such
 * panel. A second and third one makes the duplication a liability rather than a
 * convenience: two guidance panels that look different imply they mean
 * different things, and a reviewer reading one after the other would have to
 * work out whether the difference was deliberate. Keeping the chrome in one
 * module means it cannot drift.
 *
 * What is NOT here: ToneHeading (the For / Against pair). The interview panels
 * have no For/Against axis, so it stays with the screen that has one.
 */

/**
 * A group heading: one tier above the section headings beneath it.
 *
 * Tinted and bordered rather than just larger, because the sections it covers
 * already use the only two weights available at this size. `first:border-t-0`
 * keeps it from doubling the drawer header's own bottom border.
 */
export function GroupHeading({ label }: { label: string }) {
  return (
    <h3 className="border-y border-slate-200 bg-slate-50 px-6 py-2 text-xs font-semibold uppercase tracking-wider text-slate-500 first:border-t-0">
      {label}
    </h3>
  )
}

const DOT: Record<'for' | 'against' | 'bar', string> = {
  for: 'bg-emerald-500',
  against: 'bg-rose-500',
  bar: 'bg-slate-300',
}

/** One list of guidance points. */
export function GuidanceList({
  points,
  tone,
  className = 'mt-2',
}: {
  points: string[]
  tone: 'for' | 'against' | 'bar'
  className?: string
}) {
  return (
    <ul className={`${className} space-y-1.5`}>
      {points.map((point) => (
        <li key={point} className="flex gap-2 text-xs leading-relaxed text-slate-700">
          <span aria-hidden className={`mt-1.5 h-1 w-1 shrink-0 rounded-full ${DOT[tone]}`} />
          <span>{point}</span>
        </li>
      ))}
    </ul>
  )
}

/**
 * The shell: a Drawer, the title row with its Close button, and a scrolling
 * body. Every guidance panel had its own copy of this header, down to the
 * button's padding.
 *
 * The body is the scroll container rather than the panel, so the title stays
 * put while a long rubric moves under it.
 */
export function GuidanceDrawer({
  title,
  label,
  side = 'right',
  className = 'max-w-lg',
  onClose,
  children,
}: {
  title: string
  /** Accessible name for the dialog. Defaults to the visible title. */
  label?: string
  side?: 'right' | 'bottom'
  className?: string
  onClose: () => void
  children: ReactNode
}) {
  return (
    <Drawer side={side} label={label ?? title} onClose={onClose} className={className}>
      <div className="shrink-0 border-b border-slate-200 px-6 py-4">
        <div className="flex items-start justify-between gap-4">
          <h2 className="font-display text-lg font-bold text-slate-900">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-500 hover:bg-slate-50 hover:text-slate-900"
          >
            Close
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
    </Drawer>
  )
}
