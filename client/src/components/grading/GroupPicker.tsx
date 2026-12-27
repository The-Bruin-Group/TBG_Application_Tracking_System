import { useCallback, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import type { GroupProgress } from '../../lib/gradingQueue'
import { interviewShortTime } from '../../lib/interviews'
import { Drawer } from '../ui'
import { ArrowRightIcon, CheckIcon, UsersIcon } from '../icons'
import { useDismiss } from '../useDismiss'
import { useMediaQuery } from '../../lib/useMediaQuery'

/**
 * The round's groups as a list of buttons, with the reviewer's progress through
 * each. Choosing one claims it, which can fail (outside the grading window, or
 * a dropped connection), so the list owns the busy and error state and stays
 * put until the claim has landed.
 */
export function GroupList({
  groups,
  selectedGroupId,
  onChoose,
  onChosen,
}: {
  groups: GroupProgress[]
  selectedGroupId: string | null
  /** Claim and open the group. Throws with a readable message on failure. */
  onChoose: (groupId: string) => Promise<void>
  /** Called once a choice has landed — the popover uses it to close. */
  onChosen?: () => void
}) {
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function choose(groupId: string) {
    if (busyId) return
    if (groupId === selectedGroupId) {
      onChosen?.()
      return
    }
    setBusyId(groupId)
    setError(null)
    try {
      await onChoose(groupId)
      onChosen?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open that group.')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <>
      {/* Sticky: the group you tapped may be far down a scrolled list, and an
          error left at the top of it would never be seen. */}
      {error && (
        <p role="alert" className="sticky top-0 z-10 border-b border-danger/20 bg-danger-bg px-4 py-2 text-xs font-medium text-danger-fg">
          {error}
        </p>
      )}
      <ul className="divide-y divide-slate-100">
        {groups.map((group) => {
          const current = group.id === selectedGroupId
          const complete = group.total > 0 && group.done === group.total
          const pct = group.total > 0 ? (group.done / group.total) * 100 : 0
          return (
            <li key={group.id}>
              <button
                type="button"
                onClick={() => choose(group.id)}
                disabled={busyId !== null}
                aria-current={current ? 'true' : undefined}
                className={`flex min-h-12 w-full items-center gap-3 px-4 py-2.5 text-left transition-colors disabled:cursor-wait ${
                  current ? 'bg-bruin-50' : 'hover:bg-slate-50'
                }`}
              >
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className={`truncate text-sm ${current ? 'font-semibold text-bruin-800' : 'font-medium text-slate-900'}`}>
                      {group.label}
                    </span>
                    {group.hosting && (
                      <span className="shrink-0 rounded bg-bruin-600 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-white">
                        Hosting
                      </span>
                    )}
                  </span>
                  {group.starts_at && (
                    <span className="mt-0.5 block text-[11px] text-slate-500">{interviewShortTime(group.starts_at)}</span>
                  )}
                  <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-slate-100" aria-hidden>
                    <span
                      className={`block h-full rounded-full ${complete ? 'bg-success' : 'bg-bruin-500'}`}
                      style={{ width: `${pct}%` }}
                    />
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1 text-xs font-semibold text-slate-500">
                  {busyId === group.id ? (
                    <span className="text-bruin-700">Joining…</span>
                  ) : (
                    <>
                      {complete && <CheckIcon className="h-3.5 w-3.5 text-success" />}
                      <span className="tabular">
                        {group.done}/{group.total}
                      </span>
                      <span className="sr-only">graded</span>
                    </>
                  )}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </>
  )
}

/**
 * The group switcher, on the grading screen above the rubric: a popover from
 * `sm` up, a bottom sheet on phones, where an anchored list is out of a thumb's
 * reach. `stretch` fills its container (the rubric column) instead of sizing to
 * its label.
 */
export function GroupPicker({
  groups,
  selectedGroupId,
  onChoose,
  showManageLink,
  stretch = false,
}: {
  groups: GroupProgress[]
  selectedGroupId: string | null
  onChoose: (groupId: string) => Promise<void>
  /** Admins keep a way to the Groups page, where groups are drawn and moved. */
  showManageLink: boolean
  /** Fill the container's width, label at the left and chevron at the right. */
  stretch?: boolean
}) {
  const [open, setOpen] = useState(false)
  const wide = useMediaQuery('(min-width: 640px)')
  const containerRef = useRef<HTMLDivElement>(null)
  const close = useCallback(() => setOpen(false), [])
  // The sheet brings its own backdrop and Escape handling.
  useDismiss(containerRef, open && wide, close)

  const current = groups.find((g) => g.id === selectedGroupId) ?? null
  const heading = `${groups.length} group${groups.length === 1 ? '' : 's'}`

  const body = (
    <>
      <GroupList
        groups={groups}
        selectedGroupId={selectedGroupId}
        onChoose={onChoose}
        onChosen={close}
      />
      {showManageLink && (
        <Link
          to="/groups"
          className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs font-semibold text-bruin-700 hover:bg-slate-50"
        >
          Manage groups
          <ArrowRightIcon className="h-3.5 w-3.5" />
        </Link>
      )}
    </>
  )

  return (
    <div ref={containerRef} className={`relative ${stretch ? 'w-full' : ''}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={`flex h-10 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 ${
          stretch ? 'w-full' : 'max-w-[45vw] sm:max-w-none'
        }`}
      >
        <UsersIcon className="h-4 w-4 shrink-0 text-slate-500" />
        <span className={`truncate ${stretch ? 'flex-1 text-left' : ''}`}>{current?.label ?? 'Choose group'}</span>
        {current && (
          <span className="tabular shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">
            {current.done}/{current.total}
          </span>
        )}
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden>
          <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open &&
        (wide ? (
          <div className="absolute right-0 top-full z-30 mt-1.5 w-80 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg">
            <p className="border-b border-slate-100 px-4 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              {heading}
            </p>
            <div className="max-h-[min(24rem,60vh)] overflow-y-auto">{body}</div>
          </div>
        ) : (
          <Drawer side="bottom" label="Choose a group" onClose={close} className="">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <h2 className="text-sm font-semibold text-slate-900">{heading}</h2>
              <button
                type="button"
                onClick={close}
                className="rounded-md px-2 py-1 text-sm text-slate-500 hover:bg-slate-100"
              >
                Close
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{body}</div>
          </Drawer>
        ))}
    </div>
  )
}
