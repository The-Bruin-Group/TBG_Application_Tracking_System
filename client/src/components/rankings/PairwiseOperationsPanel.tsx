import type { PairwiseAssignmentSummary } from '../../types'
import { Button, Card, Spinner } from '../ui'
import { CheckIcon, UsersIcon, XIcon } from '../icons'
import { PairwiseCoverageSummary } from './PairwiseCoverageSummary'

export function PairwiseOperationsPanel({
  targetCoverage,
  onTargetCoverageChange,
  mode,
  onModeChange,
  activeReviewerCount,
  totalReviewerCount,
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
  targetCoverage: number
  onTargetCoverageChange: (coverage: number) => void
  mode: 'full' | 'top_up'
  onModeChange: (mode: 'full' | 'top_up') => void
  activeReviewerCount: number
  totalReviewerCount: number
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
  return (
    <Card className="px-6 py-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Pairwise Assignment Generator
          </h2>
          <p className="mt-0.5 text-sm text-slate-500">
            Hands out name-blind “which is stronger?” comparisons until the pool links
            into a single ranking.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
            <span>Comparisons per candidate:</span>
            <input
              type="number"
              min={1}
              max={10}
              value={targetCoverage}
              onChange={(event) => {
                onTargetCoverageChange(Math.max(1, Number(event.target.value)))
              }}
              className="w-16 rounded-md border border-slate-300 px-2 py-1.5 text-sm outline-none focus:border-bruin-500"
            />
          </label>
          <div className="flex items-center gap-2 text-sm font-medium text-slate-700">
            <span>Mode:</span>
            <select
              value={mode}
              onChange={(e) => {
                onModeChange(e.target.value as 'full' | 'top_up')
              }}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm outline-none focus:border-bruin-500 shadow-2xs"
            >
              <option value="full">Full Pool Plan</option>
              <option value="top_up">Top-up Low Coverage Only</option>
            </select>
          </div>
          <button
            type="button"
            onClick={onOpenReviewerModal}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition shadow-2xs cursor-pointer"
          >
            <UsersIcon className="h-3.5 w-3.5 text-slate-500" />
            <span>Reviewers ({activeReviewerCount}/{totalReviewerCount})</span>
          </button>
          <Button
            variant="secondary"
            onClick={onPreview}
            disabled={previewLoading || generating || !cyclePresent || activeReviewerCount === 0}
          >
            {previewLoading ? 'Analyzing…' : 'Preview Plan'}
          </Button>
          <Button
            onClick={onGenerateAssignments}
            disabled={generating || !cyclePresent || activeReviewerCount === 0}
          >
            {generating ? 'Generating…' : 'Generate assignments'}
          </Button>
          <Button
            variant="secondary"
            onClick={onPrune}
            disabled={pruning || generating || !cyclePresent}
            title="Prune surplus unsubmitted comparisons exceeding target coverage"
          >
            {pruning ? 'Pruning…' : 'Prune surplus'}
          </Button>
          <Button
            variant="secondary"
            onClick={onRebalance}
            disabled={rebalancing || generating || !cyclePresent}
          >
            {rebalancing ? 'Rebalancing…' : 'Rebalance load'}
          </Button>
        </div>
      </div>

      <p className="mt-3 text-right text-xs text-slate-500">
        <span className="tabular font-semibold text-slate-700">{poolComparisonCount ?? 0}</span>{' '}
        comparison{(poolComparisonCount ?? 0) === 1 ? '' : 's'} generated across all cohorts
      </p>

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

      <div className="mt-5">
        {summaryLoading || !assignmentSummary ? (
          <Spinner label="Loading coverage" />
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
