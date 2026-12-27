import { useEffect, useRef } from 'react'
import type { DeliberationCandidate } from '../../api/deliberation'
import type { GradeCohort, Stage } from '../../types'
import { GRADE_COHORT_LABELS } from '../../types'
import { COHORT_ORDER, type SelectAllState } from '../../lib/rosterFilters'
import { toldLabel } from '../../lib/emailRecipients'
import { Button, Card, EmptyState, Spinner } from '../ui'
import { CheckIcon, FlagIcon, XIcon } from '../icons'

// The predicates these name live in lib/rosterFilters, so the cohort counter
// can reuse them. Re-exported here because the page and the barrel have always
// imported the types from this module.
export type { CohortFilter, StatusFilter } from '../../lib/rosterFilters'
import type { CohortFilter, StatusFilter } from '../../lib/rosterFilters'

export function DeliberationRoster({
  filteredCandidates,
  selectedId,
  onSelectCandidate,
  selectedAppIds,
  onToggleSelectApp,
  selectAllState,
  onToggleSelectAll,
  onClearSelection,
  searchQuery,
  onSearchChange,
  cohortFilter,
  onCohortFilterChange,
  cohortCounts,
  ranks,
  makeupAppIds,
  statusFilter,
  onStatusFilterChange,
  currentStage,
  isFinalStage,
  onBatchAdvance,
  onBatchReject,
  onBatchNotify,
  loading,
  busy,
}: {
  filteredCandidates: DeliberationCandidate[]
  selectedId: string | null
  onSelectCandidate: (id: string) => void
  selectedAppIds: Set<string>
  onToggleSelectApp: (id: string, e: React.MouseEvent) => void
  /** The Select all box over the rows in view (#170). */
  selectAllState: SelectAllState
  onToggleSelectAll: () => void
  onClearSelection: () => void
  searchQuery: string
  onSearchChange: (q: string) => void
  cohortFilter: CohortFilter
  onCohortFilterChange: (c: CohortFilter) => void
  /** Per-cohort headcount for the dropdown. Counted before the cohort filter. */
  cohortCounts: Record<GradeCohort, number> & { total: number }
  /** Each candidate's rank in the whole round (see rankCandidates); null if unscored. */
  ranks: Map<string, number | null>
  /** Candidates seated in one of this round's make-up groups (#175). */
  makeupAppIds: Set<string>
  statusFilter: StatusFilter
  onStatusFilterChange: (s: StatusFilter) => void
  currentStage: Stage
  isFinalStage: boolean
  onBatchAdvance: () => void
  onBatchReject: () => void
  onBatchNotify: () => void
  loading: boolean
  busy: boolean
}) {
  return (
    <Card className="flex h-full flex-col overflow-hidden">
      {/* Filter Bar */}
      <div className="border-b border-slate-200 bg-slate-50/70 p-2.5 space-y-2">
        <input
          type="search"
          placeholder="Search candidate, email, major…"
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-bruin-500"
        />
        <div className="grid grid-cols-2 gap-1.5">
          <select
            value={cohortFilter}
            onChange={(e) => onCohortFilterChange(e.target.value as CohortFilter)}
            className="w-full truncate rounded-md border border-slate-300 bg-white px-1.5 py-1 text-[11px] outline-none focus:border-bruin-500 shadow-2xs"
          >
            <option value="all">All cohorts ({cohortCounts.total})</option>
            {COHORT_ORDER.map((cohort) => (
              <option key={cohort} value={cohort}>
                {GRADE_COHORT_LABELS[cohort]} ({cohortCounts[cohort]})
              </option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => onStatusFilterChange(e.target.value as StatusFilter)}
            className="w-full truncate rounded-md border border-slate-300 bg-white px-1.5 py-1 text-[11px] outline-none focus:border-bruin-500 shadow-2xs"
          >
            <option value="all">All decisions</option>
            <option value="undecided">Undecided</option>
            <option value="advancing">{isFinalStage ? 'Accepted' : 'Advancing'}</option>
            <option value="rejected">Not Selected</option>
            <option value="flagged">Flagged</option>
          </select>
        </div>

        {/* Batch Selection Action Bar */}
        {selectedAppIds.size > 0 && (
          <div className="rounded-lg bg-bruin-50 p-2 text-xs space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-bruin-800 text-[11px]">
                {selectedAppIds.size} selected
              </span>
              <button
                onClick={onClearSelection}
                className="text-slate-500 hover:text-slate-800 text-[11px] cursor-pointer underline"
              >
                Clear
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1">
              <Button
                variant="gold"
                size="sm"
                className="py-0.5 px-1.5 text-[11px] justify-center"
                onClick={onBatchAdvance}
                disabled={busy}
              >
                {isFinalStage ? 'Accept' : 'Advance'}
              </Button>
              <Button
                variant="danger"
                size="sm"
                className="py-0.5 px-1.5 text-[11px] justify-center"
                onClick={onBatchReject}
                disabled={busy}
              >
                Reject
              </Button>
            </div>
            <Button
              variant="secondary"
              size="sm"
              className="w-full py-0.5 px-1.5 text-[11px] justify-center"
              onClick={onBatchNotify}
              disabled={busy}
            >
              Notify Candidates
            </Button>
          </div>
        )}
      </div>

      {/* Select all: the rows in view, never the ones the filters hide. */}
      {!loading && filteredCandidates.length > 0 && (
        <label className="flex cursor-pointer items-center gap-2.5 border-b border-slate-200 px-3 py-1.5 text-[11px] text-slate-600 hover:bg-slate-50">
          <SelectAllBox state={selectAllState} onToggle={onToggleSelectAll} />
          <span>
            {selectAllState !== 'all'
              ? `Select all ${filteredCandidates.length} in view`
              : filteredCandidates.length === 1
                ? 'The 1 in view is selected'
                : `All ${filteredCandidates.length} in view selected`}
          </span>
        </label>
      )}

      {/* Candidates List */}
      <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
        {loading ? (
          <div className="py-12">
            <Spinner label="Loading deliberation roster…" />
          </div>
        ) : filteredCandidates.length === 0 ? (
          <EmptyState
            title="No candidates match"
            hint="Try resetting your search query or cohort/decision filters."
          />
        ) : (
          filteredCandidates.map((c) => {
            const isSelected = c.application.id === selectedId
            const isChecked = selectedAppIds.has(c.application.id)
            const isAdvancing =
              c.application.status !== 'rejected' &&
              (c.application.status === 'accepted' || c.application.stage !== currentStage)
            const isRejected = c.application.status === 'rejected'
            const rank = ranks.get(c.application.id) ?? null

            return (
              <div
                key={c.application.id}
                onClick={() => onSelectCandidate(c.application.id)}
                className={`group relative flex cursor-pointer items-start gap-2.5 p-3 transition ${
                  isSelected
                    ? 'bg-bruin-50 ring-1 ring-inset ring-bruin-300/70'
                    : 'hover:bg-slate-50'
                }`}
              >
                <input
                  type="checkbox"
                  checked={isChecked}
                  onChange={(e) => onToggleSelectApp(c.application.id, e as any)}
                  onClick={(e) => e.stopPropagation()}
                  className="mt-1 h-3.5 w-3.5 rounded border-slate-300 text-bruin-600 focus:ring-bruin-500"
                />

                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-1.5">
                    {/* Fixed width so names line up down the list whether the
                        rank is #1 or #142; unscored candidates get a dash. */}
                    <span
                      className="w-8 shrink-0 tabular text-[11px] font-semibold text-slate-400"
                      title={rank === null ? 'Not scored yet' : `Rank ${rank} in the round`}
                    >
                      {rank === null ? '—' : `#${rank}`}
                    </span>
                    <span className="truncate font-semibold text-sm text-slate-900">
                      {c.application.full_name}
                    </span>
                    {c.flagged && (
                      <span className="shrink-0 text-warning-fg" title="Flagged in this round" aria-label="Flagged">
                        <FlagIcon />
                      </span>
                    )}
                  </div>

                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                    <span>
                      {GRADE_COHORT_LABELS[c.application.cohort as GradeCohort]}
                    </span>
                    <span>·</span>
                    <span className="truncate">{c.application.major}</span>
                  </div>

                  {/* Status / Decision tag */}
                  <div className="mt-2 flex items-center gap-2">
                    {isAdvancing ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-success-bg px-2 py-0.5 text-[11px] font-semibold text-success-fg">
                        <CheckIcon /> {isFinalStage ? 'Accepted' : 'Advancing'}
                      </span>
                    ) : isRejected ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-danger-bg px-2 py-0.5 text-[11px] font-semibold text-danger-fg">
                        <XIcon /> Not Selected
                      </span>
                    ) : (
                      <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                        Undecided
                      </span>
                    )}
                    {makeupAppIds.has(c.application.id) && (
                      <span className="inline-flex items-center rounded-full bg-gold-100 px-2 py-0.5 text-[11px] font-semibold text-gold-700">
                        Make-up
                      </span>
                    )}
                    {c.notified_at && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700">
                        Notified
                      </span>
                    )}
                    {c.told_decision && (
                      <span className="inline-flex items-center rounded-full bg-warning-bg px-2 py-0.5 text-[11px] font-semibold text-warning-fg">
                        {toldLabel(c.told_decision, currentStage)}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )
          })
        )}
      </div>
    </Card>
  )
}

/**
 * A checkbox with a third, "some" state. `indeterminate` exists only as a DOM
 * property — there is no attribute or React prop for it — so it is set on the
 * element after each render.
 */
function SelectAllBox({ state, onToggle }: { state: SelectAllState; onToggle: () => void }) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some'
  }, [state])
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={state === 'all'}
      onChange={onToggle}
      aria-label="Select all candidates in view"
      className="h-3.5 w-3.5 rounded border-slate-300 text-bruin-600 focus:ring-bruin-500"
    />
  )
}
