import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  buildMoveTargets,
  poolsAfterSwap,
  type MoveTargetGroup,
  type MoveTargetOption,
} from '../../lib/groupMoves'
import type { ApplicantPool } from '../../types'
import { GROUP_POOL_LABELS } from '../../types'
import { ArrowRightIcon } from '../icons'
import { useDismiss } from '../useDismiss'

/** w-72, in px — the placement maths needs the number the class encodes. */
const MENU_WIDTH = 288
const GUTTER = 8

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
 * group is not an option — a group at the maximum stays listed rather than
 * silently vanishing.
 *
 * Each group offers up to two things. Clicking the group MOVES the applicant
 * into it, making it bigger than it was drawn if need be. Expanding it lists the
 * people inside, and clicking one SWAPS the two, which is the only way into a
 * group already at the maximum.
 *
 * Cross-pool destinations are offered but flagged: the groups are drawn pure,
 * and a trade across pools turns BOTH groups 'mixed', not just the one.
 *
 * The panel is portalled to the body and positioned against the trigger, not
 * absolutely inside it: GroupCard is a `overflow-hidden` Card, which clipped
 * the popover at the card's edge and hid the swap list entirely.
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
  const [pos, setPos] = useState<{
    left: number
    top?: number
    bottom?: number
    maxHeight: number
  } | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const close = useCallback(() => {
    setOpen(false)
    setExpandedId(null)
  }, [])

  // The panel is portalled, so it is not inside containerRef — without naming
  // it here, a click on a destination would count as "outside" and dismiss the
  // menu before the click landed.
  const dismissRefs = useMemo(() => [containerRef, menuRef], [])
  useDismiss(dismissRefs, open, close)

  const place = useCallback(() => {
    const r = triggerRef.current?.getBoundingClientRect()
    if (!r) return
    // Right-aligned to the trigger, then pulled back inside the viewport so the
    // panel never hangs off the edge on a phone.
    const left = Math.max(
      GUTTER,
      Math.min(r.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - GUTTER),
    )
    const below = window.innerHeight - r.bottom - GUTTER
    const above = r.top - GUTTER
    // Prefer opening downwards; flip up only when there is materially more room.
    if (below >= 220 || below >= above) {
      setPos({ left, top: r.bottom + 6, maxHeight: below - 6 })
    } else {
      setPos({ left, bottom: window.innerHeight - r.top + 6, maxHeight: above - 6 })
    }
  }, [])

  // Re-measure while open: the row can move under a scroll or a resize, and a
  // fixed panel does not follow its trigger on its own.
  useEffect(() => {
    if (!open) return
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open, place])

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
        ref={triggerRef}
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

      {open && pos && createPortal(
        <div
          ref={menuRef}
          role="menu"
          style={{
            position: 'fixed',
            left: pos.left,
            top: pos.top,
            bottom: pos.bottom,
            maxHeight: pos.maxHeight,
            width: MENU_WIDTH,
          }}
          className="z-50 flex max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg"
        >
          <div className="shrink-0 border-b border-slate-100 px-3 py-2">
            <p className="truncate text-xs font-semibold text-slate-900">{applicantName}</p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Move to · {GROUP_POOL_LABELS[applicantPool]} applicant
            </p>
          </div>

          <ul className="min-h-0 flex-1 overflow-y-auto py-1">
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
                      aria-label={
                        target.moveDisabled
                          ? `${target.label} is full`
                          : `Move to ${target.label}, ${target.memberCount} in it now`
                      }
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
                          {GROUP_POOL_LABELS[target.pool]}
                          {target.crossPool && !target.moveDisabled && (
                            <span className="ml-1 font-semibold text-warning-fg">
                              · becomes mixed
                            </span>
                          )}
                          {target.grows && (
                            <span className="ml-1 text-slate-600">
                              · goes to {target.memberCount + 1}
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
                        {target.full ? 'Full' : target.memberCount}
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
                            aria-label={`Swap places with ${partner.fullName} in ${target.label}`}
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
        </div>,
        document.body,
      )}
    </div>
  )
}
