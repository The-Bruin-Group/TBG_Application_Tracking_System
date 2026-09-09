import { useEffect, useRef, useState } from 'react'
import {
  buildMoveTargets,
  type MoveTargetGroup,
} from '../../lib/groupMoves'
import type { ApplicantPool } from '../../types'
import { ArrowRightIcon } from '../icons'

const POOL_LABELS: Record<string, string> = {
  freshman: 'Freshman',
  sophomore_plus: 'Sophomore+',
  mixed: 'Mixed',
}

/**
 * Per-applicant destination picker, admin only.
 *
 * A popover rather than a drag target: it works on a phone (admins run these
 * rounds from the floor), it is keyboard-reachable, and it can show *why* a
 * group is not available — a full group stays listed and disabled rather than
 * silently vanishing.
 *
 * Cross-pool destinations are offered but flagged: the groups are drawn pure,
 * and the server flips the destination's badge to 'mixed' when the move lands.
 */
export function MoveApplicantMenu({
  applicantName,
  applicantPool,
  currentGroupId,
  groups,
  busy,
  onMove,
  label = 'Move',
}: {
  applicantName: string
  applicantPool: ApplicantPool
  currentGroupId: string | null
  groups: MoveTargetGroup[]
  busy: boolean
  onMove: (toGroupId: string) => void
  label?: string
}) {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return

    function onPointerDown(event: MouseEvent) {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false)
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false)
    }

    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const targets = buildMoveTargets(applicantPool, currentGroupId, groups)

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={busy || targets.length === 0}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Move ${applicantName} to another group`}
        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
      >
        {busy ? 'Moving…' : label}
        <ArrowRightIcon className="h-3 w-3 text-slate-400" />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 z-20 mt-1.5 w-64 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg"
        >
          <div className="border-b border-slate-100 px-3 py-2">
            <p className="truncate text-xs font-semibold text-slate-900">{applicantName}</p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Move to · {POOL_LABELS[applicantPool] ?? applicantPool} applicant
            </p>
          </div>

          <ul className="max-h-64 overflow-y-auto py-1">
            {targets.map((target) => (
              <li key={target.id}>
                <button
                  type="button"
                  role="menuitem"
                  disabled={target.disabled}
                  onClick={() => {
                    setOpen(false)
                    onMove(target.id)
                  }}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent cursor-pointer"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-medium text-slate-800">
                      {target.label}
                    </span>
                    <span className="block text-[11px] text-slate-500">
                      {POOL_LABELS[target.pool] ?? target.pool}
                      {target.crossPool && (
                        <span className="ml-1 font-semibold text-warning-fg">
                          · becomes mixed
                        </span>
                      )}
                    </span>
                  </span>
                  <span
                    className={`tabular shrink-0 text-[11px] font-semibold ${
                      target.full ? 'text-slate-400' : 'text-slate-600'
                    }`}
                  >
                    {target.full ? 'Full' : `${target.memberCount}/${target.capacity}`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
