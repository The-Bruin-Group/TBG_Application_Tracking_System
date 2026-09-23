import { useCallback, useMemo, useRef, useState } from 'react'
import {
  buildMoveTargets,
  poolsAfterSwap,
  type MoveTargetGroup,
  type MoveTargetOption,
} from '../../lib/groupMoves'
import type { ApplicantPool } from '../../types'
import { ArrowRightIcon } from '../icons'
import { useDismiss } from '../useDismiss'

const POOL_LABELS: Record<string, string> = {
  freshman: 'Freshman',
  sophomore_plus: 'Sophomore+',
  mixed: 'Mixed',
}

/** Chevron for the swap disclosure; rotates a quarter turn when open. */
function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.5}
      aria-hidden="true"
      className={`h-3 w-3 shrink-0 text-slate-400 transition-transform ${open ? 'rotate-90' : ''}`}
    >
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
    </svg>
  )
}

/**
 * Per-applicant destination picker, admin only.
 *
 * A popover rather than a drag target: it works on a phone (admins run these
 * rounds from the floor), it is keyboard-reachable, and it can show *why* a
 * group is not an option — a group with no free seat stays listed rather than
 * silently vanishing.
 *
 * Each group offers up to two things. Clicking the group MOVES the applicant
 * into a free seat. Expanding it lists the people inside, and clicking one
 * SWAPS the two — which is the only way into a group that is already full,
 * since a trade is net-zero and never trips the capacity trigger. A full group
 * therefore reads "Swap only" instead of going dead.
 *
 * Cross-pool destinations are offered but flagged: the groups are drawn pure,
 * and a trade across pools turns BOTH groups 'mixed', not just the one.
 */
export function MoveApplicantMenu({
  applicantName,
  applicantPool,
  applicationId,
  currentGroupId,
  groups,
  busy,
  onMove,
  onSwap,
  label = 'Move',
}: {
  applicantName: string
  applicantPool: ApplicantPool
  applicationId: string
  currentGroupId: string | null
  groups: MoveTargetGroup[]
  busy: boolean
  onMove: (toGroupId: string) => void
  /** Absent on the unassigned card: an unseated applicant has nothing to trade. */
  onSwap?: (partnerApplicationId: string) => void
  label?: string
}) {
  const [open, setOpen] = useState(false)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const close = useCallback(() => {
    setOpen(false)
    setExpandedId(null)
  }, [])
  useDismiss(containerRef, open, close)

  const targets = buildMoveTargets(applicantPool, currentGroupId, groups)
  const fromGroup = useMemo(
    () => groups.find((g) => g.id === currentGroupId) ?? null,
    [groups, currentGroupId],
  )

  /**
   * Whether trading with this person dirties a badge that is currently pure.
   * Uses the real preview rather than the raw cross-pool flag, so a trade that
   * leaves both groups pure — or cleans one up — is not warned about.
   */
  function dirtiesAPool(target: MoveTargetOption, partnerApplicationId: string) {
    const toGroup = groups.find((g) => g.id === target.id)
    if (!fromGroup || !toGroup) return false
    const after = poolsAfterSwap({
      fromGroup,
      toGroup,
      applicationId,
      partnerApplicationId,
    })
    return (
      (after.from === 'mixed' && fromGroup.pool !== 'mixed') ||
      (after.to === 'mixed' && toGroup.pool !== 'mixed')
    )
  }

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
          className="absolute right-0 z-20 mt-1.5 w-72 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg"
        >
          <div className="border-b border-slate-100 px-3 py-2">
            <p className="truncate text-xs font-semibold text-slate-900">{applicantName}</p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Move to · {POOL_LABELS[applicantPool] ?? applicantPool} applicant
            </p>
          </div>

          <ul className="max-h-72 overflow-y-auto py-1">
            {targets.map((target) => {
              const expanded = expandedId === target.id
              const canSwap = Boolean(onSwap) && target.swapTargets.length > 0
              return (
                <li key={target.id}>
                  <div className="flex items-stretch">
                    <button
                      type="button"
                      role="menuitem"
                      disabled={target.moveDisabled}
                      onClick={() => {
                        close()
                        onMove(target.id)
                      }}
                      className="flex min-w-0 flex-1 items-center justify-between gap-2 px-3 py-2 text-left transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent cursor-pointer"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-xs font-medium text-slate-800">
                          {target.label}
                        </span>
                        <span className="block text-[11px] text-slate-500">
                          {POOL_LABELS[target.pool] ?? target.pool}
                          {target.crossPool && !target.moveDisabled && (
                            <span className="ml-1 font-semibold text-warning-fg">
                              · becomes mixed
                            </span>
                          )}
                          {/* A full group is not a dead end any more: say what
                              is still possible rather than only what is not. */}
                          {target.moveDisabled && canSwap && (
                            <span className="ml-1 font-semibold text-slate-600">· swap only</span>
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

                    {canSwap && (
                      <button
                        type="button"
                        onClick={() => setExpandedId(expanded ? null : target.id)}
                        aria-expanded={expanded}
                        aria-label={`Show who is in ${target.label} to swap with`}
                        className="flex shrink-0 items-center border-l border-slate-100 px-2.5 transition hover:bg-slate-50 cursor-pointer"
                      >
                        <Chevron open={expanded} />
                      </button>
                    )}
                  </div>

                  {expanded && (
                    <ul role="group" aria-label={`Swap with someone in ${target.label}`} className="bg-slate-50/70 py-1">
                      {target.swapTargets.map((partner) => (
                        <li key={partner.applicationId}>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              close()
                              onSwap?.(partner.applicationId)
                            }}
                            className="flex w-full items-center justify-between gap-2 py-1.5 pl-7 pr-3 text-left transition hover:bg-slate-100 cursor-pointer"
                          >
                            <span className="min-w-0">
                              <span className="block truncate text-xs text-slate-800">
                                {partner.fullName}
                              </span>
                              {dirtiesAPool(target, partner.applicationId) && (
                                <span className="block text-[11px] font-semibold text-warning-fg">
                                  both groups become mixed
                                </span>
                              )}
                            </span>
                            <span className="shrink-0 text-[11px] font-semibold text-slate-500">
                              Swap
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}
