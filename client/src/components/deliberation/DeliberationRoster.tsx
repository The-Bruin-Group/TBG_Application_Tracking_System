import type { DeliberationCandidate } from '../../api/deliberation'
import type { GradeCohort, Stage } from '../../types'
import { GRADE_COHORT_LABELS } from '../../types'
import { Button, Card, EmptyState, Spinner } from '../ui'
import { CheckIcon, XIcon } from '../icons'
import { Flag } from 'lucide-react'

export type CohortFilter = GradeCohort | 'all'
export type StatusFilter = 'all' | 'undecided' | 'advancing' | 'rejected'

export function DeliberationRoster({
  filteredCandidates,
  selectedId,
  onSelectCandidate,
  selectedAppIds,
  onToggleSelectApp,
  onClearSelection,
  searchQuery,
  onSearchChange,
  cohortFilter,
  onCohortFilterChange,
  statusFilter,
  onStatusFilterChange,
  flags,
  onToggleFlag,
  flaggedOnly,
  onFlaggedOnlyChange,
  flagCount,
  currentStage,
  isFinalStage,
  onOpenCutoffModal,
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
  onClearSelection: () => void
  searchQuery: string
  onSearchChange: (q: string) => void
  cohortFilter: CohortFilter
  onCohortFilterChange: (c: CohortFilter) => void
  statusFilter: StatusFilter
  onStatusFilterChange: (s: StatusFilter) => void
  /** Application ids this admin has flagged for the round (browser-local). */
  flags: Set<string>
  onToggleFlag: (id: string) => void
  flaggedOnly: boolean
  onFlaggedOnlyChange: (on: boolean) => void
  /** Flags belonging to candidates on the roster, so the badge matches the rows. */
  flagCount: number
  currentStage: Stage
  isFinalStage: boolean
  onOpenCutoffModal: () => void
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
        <div className="flex items-center gap-1.5">
          <input
            type="search"
            // Short enough to actually fit. The old one ("Search candidate,
            // email, major…") overflowed this field by 13px even before the
            // flag toggle took 49px of the row, so it always rendered clipped;
            // the fields it listed move to the tooltip rather than being lost.
            placeholder="Search candidates…"
            title="Search by name, email, or major"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-bruin-500"
          />
          {/* Its own control, not a fourth decision option: a candidate can be
              flagged *and* advancing, and that is the pair worth filtering to. */}
          <button
            type="button"
            onClick={() => onFlaggedOnlyChange(!flaggedOnly)}
            aria-pressed={flaggedOnly}
            title={
              flaggedOnly
                ? 'Showing flagged candidates only'
                : 'Show only candidates you have flagged (saved in this browser)'
            }
            className={`inline-flex shrink-0 items-center gap-1 self-stretch rounded-md border px-2 text-[11px] font-semibold shadow-2xs transition cursor-pointer ${
              flaggedOnly
                ? 'border-warning bg-warning-bg text-warning-fg'
                : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            <Flag className="h-3.5 w-3.5" fill={flaggedOnly ? 'currentColor' : 'none'} />
            {flagCount > 0 && <span>{flagCount}</span>}
          </button>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <select
            value={cohortFilter}
            onChange={(e) => onCohortFilterChange(e.target.value as CohortFilter)}
            className="w-full truncate rounded-md border border-slate-300 bg-white px-1.5 py-1 text-[11px] outline-none focus:border-bruin-500 shadow-2xs"
          >
            <option value="all">All cohorts</option>
            <option value="freshman">Freshman</option>
            <option value="sophomore">Sophomore</option>
            <option value="junior">Junior</option>
            <option value="junior_transfer">Junior Transfer</option>
            <option value="senior">Senior</option>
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
          </select>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={onOpenCutoffModal}
          className="w-full text-[11px] py-1 justify-center"
        >
          Advance top N
        </Button>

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
            const isFlagged = flags.has(c.application.id)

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
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate font-semibold text-sm text-slate-900">
                      {c.application.full_name}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        // The row itself selects the candidate.
                        e.stopPropagation()
                        onToggleFlag(c.application.id)
                      }}
                      aria-pressed={isFlagged}
                      title={isFlagged ? 'Remove flag' : 'Flag to revisit'}
                      className={`shrink-0 rounded p-0.5 transition cursor-pointer ${
                        isFlagged
                          ? 'text-warning hover:text-warning-fg'
                          : 'text-slate-300 opacity-0 hover:text-slate-500 focus-visible:opacity-100 group-hover:opacity-100'
                      }`}
                    >
                      <Flag className="h-3.5 w-3.5" fill={isFlagged ? 'currentColor' : 'none'} />
                    </button>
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
                    {isFlagged && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-warning-bg px-2 py-0.5 text-[11px] font-semibold text-warning-fg">
                        <Flag className="h-3 w-3" fill="currentColor" /> Flagged
                      </span>
                    )}
                    {c.application.decision_notified_at && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700">
                        Notified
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
