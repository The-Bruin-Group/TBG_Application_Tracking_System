import { useEffect, useRef, useState } from 'react'
import type { PairwiseAssignmentSummary } from '../../types'
import { Button, Card, Spinner } from '../ui'
import { blockedCoverageMessage } from '../../api/pairwise'
import {
  COVERAGE_MAX,
  REVIEWER_COMPARISON_CAP,
  type CoveragePlan,
} from '../../lib/pairwiseMatching'
import { CheckIcon, MoreIcon, UsersIcon, XIcon } from '../icons'
import { PairwiseCoverageSummary } from './PairwiseCoverageSummary'

/**
 * Occasional corrective operations, kept out of the main action row.
 *
 * Prune and Rebalance are not part of running a round — they repair one after
 * the fact (surplus comparisons left by a lowered target, load skewed by a
 * mid-cycle joiner). Sitting them beside Generate gave four same-weight buttons
 * and no way to tell which one an admin actually wanted.
 */
function MaintenanceMenu({
  onPrune,
  pruning,
  onRebalance,
  rebalancing,
  disabled,
}: {
  onPrune: () => void
  pruning: boolean
  onRebalance: () => void
  rebalancing: boolean
  disabled: boolean
}) {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const busy = pruning || rebalancing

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

  const items = [
    {
      label: pruning ? 'Pruning…' : 'Prune surplus',
      hint: 'Delete unsubmitted comparisons above the target. Submitted ones are kept.',
      onClick: onPrune,
    },
    {
      label: rebalancing ? 'Rebalancing…' : 'Rebalance load',
      hint: 'Even out total comparisons per reviewer. Already-judged work counts, so reviewers who are ahead get fewer.',
      onClick: onRebalance,
    },
  ]

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={disabled || busy}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="More assignment operations"
        title="More operations"
        className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-300 bg-white text-base text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
      >
        <MoreIcon />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 z-20 mt-1.5 w-72 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg"
        >
          <p className="border-b border-slate-100 px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Maintenance
          </p>
          {items.map((item) => (
            <button
              key={item.hint}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false)
                item.onClick()
              }}
              className="block w-full px-3 py-2.5 text-left transition hover:bg-slate-50 cursor-pointer"
            >
              <span className="block text-xs font-semibold text-slate-800">{item.label}</span>
              <span className="mt-0.5 block text-[11px] leading-snug text-slate-500">
                {item.hint}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * Admin controls for the name-blind pairwise round.
 *
 * Laid out in three bands rather than one wrapping row, so the panel answers
 * three separate questions in order: what this does, what it will run with,
 * and where coverage stands.
 *
 *   1. Header — what the generator is, plus the two actions of a normal run:
 *      Preview (secondary) and Generate (primary). Everything corrective lives
 *      behind the overflow menu.
 *   2. Settings strip — the inputs Preview and Generate both read. They are
 *      parameters, not commands, and previously sat inline with the buttons
 *      where they read as more things to click.
 *   3. Coverage — the current state of the pool.
 */
export function PairwiseOperationsPanel({
  coveragePlan,
  mode,
  onModeChange,
  activeReviewerCount,
  totalReviewerCount,
  reviewerSource,
  onOpenReviewerModal,
  onPreview,
  previewLoading,
  onGenerateAssignments,
  generating,
  onPrune,
  pruning,
  onRebalance,
  rebalancing,
  cyclePresent,
  poolComparisonCount,
  actionSuccess,
  onDismissSuccess,
  actionError,
  onDismissError,
  summaryLoading,
  assignmentSummary,
  lastSummary,
  onOffloadReviewer,
}: {
  /** Comparisons per candidate the selected reviewers can carry; null while loading. */
  coveragePlan: CoveragePlan | null
  mode: 'full' | 'top_up'
  onModeChange: (mode: 'full' | 'top_up') => void
  activeReviewerCount: number
  totalReviewerCount: number
  /** Where the selection came from; null while loading. */
  reviewerSource: string | null
  onOpenReviewerModal: () => void
  onPreview: () => void
  previewLoading: boolean
  onGenerateAssignments: () => void
  generating: boolean
  onPrune: () => void
  pruning: boolean
  onRebalance: () => void
  rebalancing: boolean
  cyclePresent: boolean
  poolComparisonCount: number | null
  actionSuccess: string | null
  onDismissSuccess: () => void
  actionError: string | null
  onDismissError: () => void
  summaryLoading: boolean
  assignmentSummary: PairwiseAssignmentSummary | null
  lastSummary: PairwiseAssignmentSummary | null
  onOffloadReviewer: (reviewerId: string, reviewerName: string) => Promise<void> | void
}) {
  const noReviewers = activeReviewerCount === 0
  const blocked = !noReviewers && coveragePlan?.blocked === true
  const runDisabled = !cyclePresent || noReviewers || blocked

  return (
    <Card className="px-6 py-5">
      {/* 1. What this is, and the two actions of a normal run. */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-64 flex-1">
          <h2 className="text-base font-semibold text-slate-900">
            Pairwise generator
          </h2>
          <p className="mt-0.5 text-sm text-slate-500">
            Hands out name-blind “which is stronger?” comparisons until the pool links
            into a single ranking.
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Button
            variant="secondary"
            onClick={onPreview}
            disabled={previewLoading || generating || runDisabled}
          >
            {previewLoading ? 'Analyzing…' : 'Preview plan'}
          </Button>
          <Button onClick={onGenerateAssignments} disabled={generating || runDisabled}>
            {generating ? 'Generating…' : 'Generate assignments'}
          </Button>
          <MaintenanceMenu
            onPrune={onPrune}
            pruning={pruning}
            onRebalance={onRebalance}
            rebalancing={rebalancing}
            disabled={generating || !cyclePresent}
          />
        </div>
      </div>

      {/* 2. The parameters both actions read. */}
      <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-3 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          Settings
        </span>

        <CoverageReadout plan={coveragePlan} />

        <label className="flex items-center gap-2 text-sm text-slate-700">
          <span>Mode</span>
          <select
            value={mode}
            onChange={(e) => {
              onModeChange(e.target.value as 'full' | 'top_up')
            }}
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm outline-none focus:border-bruin-500 shadow-2xs"
          >
            <option value="full">Full pool plan</option>
            <option value="top_up">Top up low coverage only</option>
          </select>
        </label>

        <button
          type="button"
          onClick={onOpenReviewerModal}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700 transition hover:bg-slate-50 shadow-2xs cursor-pointer"
        >
          <UsersIcon className="h-3.5 w-3.5 text-slate-500" />
          <span>
            Reviewers{' '}
            <span className="tabular font-semibold">
              {activeReviewerCount}/{totalReviewerCount}
            </span>
          </span>
        </button>

        <p className="ml-auto text-xs text-slate-500">
          <span className="tabular font-semibold text-slate-700">
            {poolComparisonCount ?? '–'}
          </span>{' '}
          comparison{poolComparisonCount === 1 ? '' : 's'} generated across all cohorts
        </p>
      </div>

      {reviewerSource && cyclePresent && (
        <p className="mt-2.5 text-xs text-slate-500">Reviewers: {reviewerSource}</p>
      )}

      {noReviewers && cyclePresent && (
        <p className="mt-2.5 text-xs font-medium text-warning-fg">
          No active reviewers selected — pick at least one before previewing or generating.
        </p>
      )}

      {blocked && cyclePresent && coveragePlan && (
        <p className="mt-2.5 text-xs font-medium text-warning-fg">
          Not enough reviewers. {blockedCoverageMessage(coveragePlan)}
        </p>
      )}

      {actionSuccess && (
        <div className="mt-4 flex items-center justify-between rounded-lg border border-success/30 bg-success-bg p-3 text-sm text-success-fg">
          <div className="flex items-center gap-2">
            <span className="shrink-0"><CheckIcon /></span>
            <span>{actionSuccess}</span>
          </div>
          <button
            onClick={onDismissSuccess}
            className="text-xs font-semibold underline opacity-80 hover:opacity-100 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {actionError && (
        <div className="mt-4 flex items-start justify-between gap-2.5 rounded-lg border border-danger/30 bg-danger-bg p-3 text-sm text-danger-fg">
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 shrink-0">
              <XIcon />
            </span>
            <div>
              <span className="font-semibold">Operation failed.</span>{' '}
              {actionError}
            </div>
          </div>
          <button
            onClick={onDismissError}
            className="text-xs font-semibold underline opacity-80 hover:opacity-100 cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* 3. Where coverage stands. */}
      <div className="mt-5">
        {summaryLoading ? (
          <Spinner label="Loading coverage" />
        ) : !assignmentSummary ? (
          <p className="text-sm text-slate-500">Coverage isn’t available right now.</p>
        ) : (
          <PairwiseCoverageSummary
            summary={assignmentSummary}
            lastSummary={lastSummary}
            onOffloadReviewer={onOffloadReviewer}
          />
        )}
      </div>
    </Card>
  )
}

/**
 * Comparisons per candidate, as a result rather than an input (#164).
 *
 * The number is whatever the selected reviewers can carry under the cap. Its
 * working — reviewers, the room they have, what the number costs — sits in the
 * tooltip rather than on the strip, where it wrapped the row; hovering answers
 * "why 9 and not 10?" (pick more reviewers). Screen readers get it as text.
 */
function CoverageReadout({ plan }: { plan: CoveragePlan | null }) {
  if (!plan) {
    return <span className="text-sm text-slate-400">Comparisons per candidate: …</span>
  }
  const working =
    `${plan.reviewers} reviewer${plan.reviewers === 1 ? '' : 's'} × up to ${REVIEWER_COMPARISON_CAP} each · ` +
    `room for ${plan.capacity} more · ${plan.blocked ? 'the minimum' : 'this'} needs ${plan.pairsNeeded}`
  return (
    <div className="flex items-baseline gap-2 text-sm text-slate-700" title={working}>
      <span>Comparisons per candidate</span>
      <span
        className={`tabular rounded-md px-2 py-0.5 font-semibold ${
          plan.blocked ? 'bg-warning-bg text-warning-fg' : 'bg-white text-slate-900 ring-1 ring-slate-200'
        }`}
      >
        {plan.coverage ?? '—'}
      </span>
      <span className="text-xs text-slate-400">
        {plan.coverage === COVERAGE_MAX ? 'max' : `max ${COVERAGE_MAX}`}
      </span>
      <span className="sr-only">{working}</span>
    </div>
  )
}
