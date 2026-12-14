import type { TeamRow } from '../../api/team'
import {
  COVERAGE_MAX,
  REVIEWER_COMPARISON_CAP,
  type CoveragePlan,
  type PairwisePlanResult,
} from '../../lib/pairwiseMatching'
import { Button } from '../ui'
import { XIcon } from '../icons'

export interface PreFlightPreviewModalProps {
  isOpen: boolean
  onClose: () => void
  onConfirm: () => void
  previewResult: (PairwisePlanResult & { coveragePlan?: CoveragePlan }) | null
  targetCoverage: number
  mode: 'full' | 'top_up'
  teamMembers: TeamRow[] | null
  generating: boolean
}

export function PreFlightPreviewModal({
  isOpen,
  onClose,
  onConfirm,
  previewResult,
  targetCoverage,
  mode,
  teamMembers,
  generating,
}: PreFlightPreviewModalProps) {
  if (!isOpen || !previewResult) return null
  const capacity = previewResult.coveragePlan
  const nothingToAdd = previewResult.newPairs.length === 0

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
      <div className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-2xl border border-slate-200 bg-white p-6 shadow-xl animate-in fade-in zoom-in-95 duration-150 overflow-hidden">
        <div className="flex items-start justify-between border-b border-slate-100 pb-4">
          <div>
            <h3 className="text-lg font-bold text-slate-900">Preview pairwise plan</h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Check the assignments and reviewer spread before generating.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 cursor-pointer p-1"
          >
            <XIcon />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto py-4 space-y-5">
          {/* High-level stats */}
          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-center">
              <div className="text-[11px] font-semibold uppercase text-slate-500">New pairs</div>
              <div className="mt-1 text-2xl font-bold text-bruin-900">
                {previewResult.newPairs.length}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-center">
              <div className="text-[11px] font-semibold uppercase text-slate-500">Target coverage</div>
              <div className="mt-1 text-2xl font-bold text-bruin-900">
                {targetCoverage}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-center">
              <div className="text-[11px] font-semibold uppercase text-slate-500">Mode</div>
              <div className="mt-1 text-xs font-bold text-bruin-900 pt-2 capitalize">
                {mode === 'full' ? 'Full Pool Plan' : 'Top-Up Low Coverage'}
              </div>
            </div>
          </div>

          {capacity && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
              <span className="font-semibold text-slate-800">
                {capacity.reviewers} reviewer{capacity.reviewers === 1 ? '' : 's'} × up to {REVIEWER_COMPARISON_CAP}
              </span>{' '}
              have room for <span className="tabular font-semibold">{capacity.capacity}</span> more
              comparisons; {targetCoverage} per candidate needs{' '}
              <span className="tabular font-semibold">{capacity.pairsNeeded}</span>.
              {targetCoverage < COVERAGE_MAX && ' Select more reviewers to raise it, up to 12.'}
            </div>
          )}

          {nothingToAdd && (
            <div className="rounded-xl border border-warning/30 bg-warning-bg p-3 text-xs text-warning-fg">
              Nothing to add: every candidate already has {targetCoverage} comparisons, the most the
              selected reviewers can carry. Selecting different reviewers does not reassign existing
              work — use Rebalance load for that.
            </div>
          )}

          {/* Connectivity & Coverage Guarantees */}
          <div className="rounded-xl border border-slate-200 p-4 space-y-3">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
              Coverage
            </h4>
            <div className="grid sm:grid-cols-2 gap-3">
              <div className="rounded-lg bg-slate-50 p-3 border border-slate-100">
                <div className="flex items-center justify-between text-xs font-semibold text-slate-800 mb-1">
                  <span>Connected groups</span>
                  <span className={previewResult.summary.connectedComponents <= 1 ? 'text-success-fg font-bold' : 'text-warning'}>
                    {previewResult.summary.connectedComponents <= 1 ? 'Fully Connected (1 Group)' : `${previewResult.summary.connectedComponents} Groups`}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500">
                  Spanning bridges guarantee no disconnected silos between cohorts.
                </p>
              </div>

              <div className="rounded-lg bg-slate-50 p-3 border border-slate-100">
                <div className="flex items-center justify-between text-xs font-semibold text-slate-800 mb-1">
                  <span>Low-Coverage Candidates</span>
                  <span className={previewResult.summary.lowCoverageCandidates.length === 0 ? 'text-success-fg font-bold' : 'text-warning'}>
                    {previewResult.summary.lowCoverageCandidates.length === 0 ? '0 Remaining' : `${previewResult.summary.lowCoverageCandidates.length} Candidates`}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500">
                  Goal: all {previewResult.summary.totalCandidates} candidates meet target {targetCoverage} comparisons.
                </p>
              </div>
            </div>
          </div>

          {/* Reviewer Load Allocation */}
          <div className="space-y-2">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
              Reviewer load after this plan
            </h4>
            <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
              {previewResult.reviewerLoad.length === 0 ? (
                <div className="p-4 text-center text-xs text-slate-400">No reviewers assigned</div>
              ) : (
                previewResult.reviewerLoad.map((r) => {
                  const member = (teamMembers ?? []).find((m) => m.user.id === r.reviewerId)
                  const name = member?.user.full_name ?? r.reviewerName ?? r.reviewerId
                  return (
                    <div key={r.reviewerId} className="flex items-center justify-between px-3 py-2 text-xs">
                      <span className="font-medium text-slate-800">{name}</span>
                      <span className="rounded-full bg-bruin-100 px-2 py-0.5 font-bold text-bruin-800 tabular">
                        {r.assignedCount} / {REVIEWER_COMPARISON_CAP}
                      </span>
                    </div>
                  )
                })
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-3 border-t border-slate-100 pt-4">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={onConfirm}
            disabled={generating || previewResult.newPairs.length === 0}
          >
            {generating ? 'Generating…' : `Confirm & Create ${previewResult.newPairs.length} Pairs`}
          </Button>
        </div>
      </div>
    </div>
  )
}
