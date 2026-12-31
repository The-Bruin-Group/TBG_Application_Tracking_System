import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { DeliberationCandidate } from '../../api/deliberation'
import type { GradeCohort, Stage } from '../../types'
import { advancedFrom, GRADE_COHORT_LABELS } from '../../types'
import { COHORT_ORDER, rankingScore, type SelectAllState } from '../../lib/rosterFilters'
import { toldLabel } from '../../lib/emailRecipients'
import { Button, Card, EmptyState, SearchBox, Spinner, Tag } from '../ui'
import { FlagIcon } from '../icons'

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
  onToggleSelectApp: (id: string) => void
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
  const [picking, setPicking] = useState(false)
  // Filters can drop everyone picked, so the boxes stay until this is unticked.
  const choosing = picking || selectedAppIds.size > 0
  const listRef = useRef<HTMLUListElement>(null)
  // The up and down keys can move past the edge of the list.
  useEffect(() => {
    listRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [selectedId])

  const select = 'h-10 w-full truncate rounded-lg border border-slate-400 bg-field px-3 text-sm text-slate-900'
  return (
    <Card className="flex max-h-[32rem] min-h-0 flex-col p-3 pt-4 lg:max-h-[calc(100dvh-4rem)] xl:max-h-none">
      <div className="space-y-2 px-1 pb-2">
        <SearchBox outlined label="Search the list" placeholder="Search" value={searchQuery} onChange={onSearchChange} />
        <select
          aria-label="Year"
          value={cohortFilter}
          onChange={(e) => onCohortFilterChange(e.target.value as CohortFilter)}
          className={select}
        >
          <option value="all">Everyone ({cohortCounts.total})</option>
          {COHORT_ORDER.map((cohort) => (
            <option key={cohort} value={cohort}>
              {GRADE_COHORT_LABELS[cohort]} ({cohortCounts[cohort]})
            </option>
          ))}
        </select>
        <select
          aria-label="Decision"
          value={statusFilter}
          onChange={(e) => onStatusFilterChange(e.target.value as StatusFilter)}
          className={select}
        >
          <option value="all">Any decision</option>
          <option value="undecided">Undecided</option>
          <option value="advancing">{isFinalStage ? 'Accepted' : 'Advancing'}</option>
          <option value="rejected">Not selected</option>
          <option value="flagged">Flagged</option>
        </select>
      </div>

      {/* Select all: the rows in view, never the ones the filters hide. */}
      {choosing && !loading && filteredCandidates.length > 0 && (
        <label className="flex min-h-10 cursor-pointer items-center gap-2.5 px-3 text-sm text-slate-700">
          <SelectAllBox state={selectAllState} onToggle={onToggleSelectAll} />
          {selectAllState !== 'all'
            ? `Select all ${filteredCandidates.length} in view`
            : filteredCandidates.length === 1
              ? 'The 1 in view is selected'
              : `All ${filteredCandidates.length} in view selected`}
        </label>
      )}

      {loading ? (
        <Spinner label="Loading the list" />
      ) : filteredCandidates.length === 0 ? (
        <EmptyState title="No one matches" hint="Try clearing the search, or picking a different year or decision." />
      ) : (
        <ul ref={listRef} className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
          {filteredCandidates.map((c) => (
            <RosterRow
              key={c.application.id}
              candidate={c}
              rank={ranks.get(c.application.id) ?? null}
              makeup={makeupAppIds.has(c.application.id)}
              current={c.application.id === selectedId}
              onOpen={() => onSelectCandidate(c.application.id)}
              box={
                choosing && (
                  <input
                    type="checkbox"
                    aria-label={`Select ${c.application.full_name}`}
                    checked={selectedAppIds.has(c.application.id)}
                    onChange={() => onToggleSelectApp(c.application.id)}
                    className="mt-3.5 ml-3 h-4 w-4 shrink-0"
                  />
                )
              }
              currentStage={currentStage}
              isFinalStage={isFinalStage}
            />
          ))}
        </ul>
      )}

      <div className="space-y-2 px-3 pt-3">
        {selectedAppIds.size > 0 && (
          <div className="space-y-2">
            <p className="text-sm font-semibold text-slate-900">{selectedAppIds.size} selected</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={onBatchAdvance} disabled={busy}>
                {isFinalStage ? 'Accept' : 'Advance'}
              </Button>
              <Button variant="dangerOutline" size="sm" onClick={onBatchReject} disabled={busy}>
                Reject
              </Button>
              <Button variant="secondary" size="sm" onClick={onBatchNotify} disabled={busy}>
                Email decisions
              </Button>
            </div>
          </div>
        )}
        <label className="flex min-h-10 cursor-pointer items-center gap-2.5 text-sm text-slate-900">
          <input
            type="checkbox"
            checked={choosing}
            onChange={() => {
              setPicking(!choosing)
              if (choosing) onClearSelection()
            }}
            className="h-4 w-4"
          />
          Select several
        </label>
        <p className="hidden text-xs text-slate-600 md:block">Use the up and down keys, or J and K, to move through the list.</p>
      </div>
    </Card>
  )
}

/** Strength is a share of 1, shown out of 100; every other round is graded 1 to 5. */
const scoreText = (score: number, stage: Stage) => (stage === 'application' ? (score * 100).toFixed(1) : score.toFixed(2))

function RosterRow({
  candidate: c,
  rank,
  makeup,
  current,
  onOpen,
  box,
  currentStage,
  isFinalStage,
}: {
  candidate: DeliberationCandidate
  rank: number | null
  makeup: boolean
  current: boolean
  onOpen: () => void
  box: ReactNode
  currentStage: Stage
  isFinalStage: boolean
}) {
  const { application: app } = c
  const score = rankingScore(c, currentStage)
  const rejected = app.status === 'rejected'
  const advancing = !rejected && (app.status === 'accepted' || advancedFrom(app, currentStage))
  const tagged = makeup || c.notified_at || c.told_decision
  return (
    <li>
      <div className={`flex items-start rounded-xl ${current ? 'bg-bruin-100' : 'hover:bg-slate-50'}`}>
        {box}
        <button
          type="button"
          onClick={onOpen}
          aria-current={current}
          className="min-w-0 flex-1 cursor-pointer rounded-xl px-3 py-2.5 text-left"
        >
          <span className="flex items-center gap-1.5 text-sm text-slate-900">
            <span className="min-w-0 flex-1 truncate font-semibold">{app.full_name}</span>
            {c.flagged && (
              <span className="shrink-0 text-warning-fg" title="Flagged in this round" role="img" aria-label="Flagged">
                <FlagIcon />
              </span>
            )}
            {advancing ? (
              <Tag tone="good">{isFinalStage ? 'Accepted' : 'Advancing'}</Tag>
            ) : rejected ? (
              <Tag tone="bad">Not selected</Tag>
            ) : (
              score !== null && (
                <span className="tabular shrink-0 font-semibold" title="Score">
                  {scoreText(score, currentStage)}
                </span>
              )
            )}
          </span>
          <span className="block truncate text-xs text-slate-600">
            <span className="tabular" title={rank === null ? 'Not scored yet' : `Rank ${rank} in the round`}>
              {rank === null ? 'Not scored' : `#${rank}`}
            </span>{' '}
            · {GRADE_COHORT_LABELS[app.cohort as GradeCohort]} · {app.major}
          </span>
          {tagged && (
            <span className="mt-1.5 flex flex-wrap gap-1.5">
              {makeup && <Tag>Make-up</Tag>}
              {c.notified_at && <Tag tone="info">Emailed</Tag>}
              {c.told_decision && <Tag tone="warn">{toldLabel(c.told_decision, currentStage)}</Tag>}
            </span>
          )}
        </button>
      </div>
    </li>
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
      className="h-4 w-4"
    />
  )
}
