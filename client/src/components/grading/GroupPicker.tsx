import { useCallback, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import type { GroupProgress } from '../../lib/gradingQueue'
import { interviewShortTime } from '../../lib/interviews'
import { GuidanceDrawer } from '../GuidancePanel'
import { Tag } from '../ui'
import { ArrowRightIcon, CheckIcon } from '../icons'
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
                      <Tag>Hosting</Tag>
                    )}
                  </span>
                  {group.starts_at && (
                    <span className="mt-0.5 block text-sm text-slate-600">{interviewShortTime(group.starts_at)}</span>
                  )}
                  <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-slate-100" aria-hidden>
                    <span
                      className={`block h-full rounded-full ${complete ? 'bg-success' : 'bg-bruin-500'}`}
                      style={{ width: `${pct}%` }}
                    />
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1 text-sm text-slate-600">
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
 * The group switcher, in the grading page's heading: a popover from `sm` up, a
 * bottom sheet on phones, where an anchored list is out of a thumb's reach.
 */
export function GroupPicker({
  groups,
  selectedGroupId,
  onChoose,
  showManageLink,
}: {
  groups: GroupProgress[]
  selectedGroupId: string | null
  onChoose: (groupId: string) => Promise<void>
  /** Admins keep a way to the Groups page, where groups are drawn and moved. */
  showManageLink: boolean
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
          className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-sm font-semibold text-bruin-700 hover:bg-slate-50"
        >
          Manage groups
          <ArrowRightIcon className="h-3.5 w-3.5" />
        </Link>
      )}
    </>
  )

  return (
    <div ref={containerRef} className="relative min-w-0 flex-1 sm:flex-none">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex h-11 w-full items-center gap-3 rounded-lg border border-slate-400 bg-field px-3.5 text-left text-base text-slate-900 hover:bg-slate-50"
      >
        <span className="min-w-0 flex-1 truncate">
          {current ? `${current.label}, ${current.done} of ${current.total} scored` : 'Choose group'}
        </span>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-4 w-4 shrink-0 text-slate-600" aria-hidden>
          <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open &&
        (wide ? (
          <div className="absolute right-0 top-full z-30 mt-1.5 w-80 overflow-hidden rounded-xl bg-menu shadow-lg ring-1 ring-slate-200">
            <p className="border-b border-slate-100 px-4 py-2.5 text-sm font-medium text-slate-600">
              {heading}
            </p>
            <div className="max-h-[min(24rem,60vh)] overflow-y-auto">{body}</div>
          </div>
        ) : (
          <GuidanceDrawer side="bottom" title={heading} label="Choose a group" onClose={close} className="">
            {body}
          </GuidanceDrawer>
        ))}
    </div>
  )
}
