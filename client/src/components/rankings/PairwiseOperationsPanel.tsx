import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { PairwiseAssignmentSummary } from '../../types'
import { Button, buttonClass, Card } from '../ui'
import { blockedCoverageMessage } from '../../api/pairwise'
import { COVERAGE_MAX, REVIEWER_COMPARISON_CAP, type CoveragePlan } from '../../lib/pairwiseMatching'
import { MoreIcon } from '../icons'
import { CoverageMeters, coverageVerdict } from './PairwiseCoverageSummary'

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
        className={`${buttonClass('ghost')} w-10 px-0!`}
      >
        <MoreIcon />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 z-20 mt-1.5 w-72 overflow-hidden rounded-xl bg-menu py-1.5 shadow-lg ring-1 ring-slate-200"
        >
          {items.map((item) => (
            <button
              key={item.hint}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false)
                item.onClick()
              }}
              className="block w-full px-4 py-2.5 text-left transition hover:bg-slate-50 cursor-pointer"
            >
              <span className="block text-sm font-medium text-slate-900">{item.label}</span>
              <span className="mt-0.5 block text-xs leading-snug text-slate-600">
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
 * Admin controls for the name-blind resume comparisons: whether everyone can be
 * ranked yet, the two buttons of a normal run, and the settings both of them read.
 * Anything corrective is behind the menu.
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
  actionSuccess,
  onDismissSuccess,
  actionError,
  onDismissError,
  summaryLoading,
  summary,
}: {
  /** Comparisons per person the selected reviewers can carry; null while loading. */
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
  actionSuccess: string | null
  onDismissSuccess: () => void
  actionError: string | null
  onDismissError: () => void
  summaryLoading: boolean
  summary: PairwiseAssignmentSummary | null
}) {
  const noReviewers = activeReviewerCount === 0
  const blocked = !noReviewers && coveragePlan?.blocked === true
  const runDisabled = !cyclePresent || noReviewers || blocked
  const verdict = summary
    ? coverageVerdict(summary)
    : {
        title: 'Resume comparisons',
        detail: summaryLoading ? 'Checking who has enough comparisons…' : 'How many comparisons people have isn’t available right now.',
      }

  return (
    <Card className="space-y-6 px-7 py-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-64 flex-1">
          <h2 className="text-base font-semibold text-slate-900">{verdict.title}</h2>
          <p className="mt-0.5 text-sm text-slate-700">{verdict.detail}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" onClick={onPreview} disabled={previewLoading || generating || runDisabled}>
            {previewLoading ? 'Working it out…' : 'Preview'}
          </Button>
          <Button onClick={onGenerateAssignments} disabled={generating || runDisabled}>
            {generating ? 'Generating…' : 'Generate comparisons'}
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

      {actionSuccess && (
        <Result tone="good" onDismiss={onDismissSuccess}>
          {actionSuccess}
        </Result>
      )}
      {actionError && (
        <Result tone="bad" onDismiss={onDismissError}>
          <span className="font-semibold">That didn’t work.</span> {actionError}
        </Result>
      )}

      {summary && <CoverageMeters summary={summary} />}

      <div className="flex flex-wrap items-end gap-x-6 gap-y-4 border-t border-slate-100 pt-5 text-sm">
        <div>
          <div className="mb-1.5 font-medium text-slate-900">Comparisons per person</div>
          <div className="flex min-h-10 items-center gap-2 text-slate-600">
            <span className="text-xl font-semibold tabular text-slate-900">{coveragePlan ? (coveragePlan.coverage ?? '–') : '…'}</span>
            {coveragePlan?.coverage === COVERAGE_MAX ? 'the most there can be' : `up to ${COVERAGE_MAX} with more reviewers`}
          </div>
        </div>

        <label className="font-medium text-slate-900">
          <span className="mb-1.5 block">What to generate</span>
          <select
            value={mode}
            onChange={(e) => onModeChange(e.target.value as 'full' | 'top_up')}
            className="h-10 rounded-lg border border-slate-400 bg-field px-3 font-normal"
          >
            <option value="full">Full pool plan</option>
            <option value="top_up">Top up low coverage only</option>
          </select>
        </label>

        <div>
          <div className="mb-1.5 font-medium text-slate-900">Reviewers</div>
          <Button variant="secondary" onClick={onOpenReviewerModal} aria-label={`Choose reviewers, ${activeReviewerCount} of ${totalReviewerCount} picked`}>
            {activeReviewerCount === totalReviewerCount ? `All ${totalReviewerCount}` : `${activeReviewerCount} of ${totalReviewerCount}`}
          </Button>
        </div>

        <div className="min-w-56 flex-1 space-y-0.5 text-xs text-slate-600">
          {coveragePlan && !noReviewers && (
            <p>
              {coveragePlan.blocked ? 'The minimum needs' : 'Needs'} {coveragePlan.pairsNeeded} comparisons. There’s room for{' '}
              {coveragePlan.capacity} more, at up to {REVIEWER_COMPARISON_CAP} per reviewer.
            </p>
          )}
          {reviewerSource && cyclePresent && <p>{reviewerSource}</p>}
        </div>
      </div>

      {cyclePresent && (noReviewers || (blocked && coveragePlan)) && (
        <p className="text-sm font-medium text-warning-fg">
          {noReviewers
            ? 'No reviewers are picked. Pick at least one to preview or generate.'
            : `Not enough reviewers. ${blockedCoverageMessage(coveragePlan!)}`}
        </p>
      )}
    </Card>
  )
}

function Result({ tone, onDismiss, children }: { tone: 'good' | 'bad'; onDismiss: () => void; children: ReactNode }) {
  return (
    <div
      role="status"
      className={`flex items-start justify-between gap-4 rounded-xl px-4 py-3 text-sm ${
        tone === 'good' ? 'bg-success-bg text-success-fg' : 'bg-danger-bg text-danger-fg'
      }`}
    >
      <p>{children}</p>
      <button type="button" onClick={onDismiss} className="shrink-0 cursor-pointer font-medium underline underline-offset-2">
        Dismiss
      </button>
    </div>
  )
}
