import { useState, useEffect } from 'react'
import { Link } from 'react-router-dom'
import { getAdminOverview, type AdminOverview } from '../api/overview'
import { COHORT_STAGES, STAGE_LABELS, reviewRouteForStage } from '../types'
import { useCycle } from '../context/CycleContext'
import { useQuery } from '@tanstack/react-query'
import RoundTimeline from '../components/RoundTimeline'
import RoundSignups from '../components/RoundSignups'
import { Button, Card, EmptyState, Spinner } from '../components/ui'
import { ArrowRightIcon, CheckIcon } from '../components/icons'

/**
 * The admin landing screen: recruitment funnel status, grading progress,
 * and real-time blockers requiring attention.
 *
 * Scoped to the currently selected recruitment cycle.
 */
export default function AdminHome() {
  const { cycle, loading: cycleLoading } = useCycle()
  const [showAttentionModal, setShowAttentionModal] = useState(false)

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowAttentionModal(false)
    }
    if (showAttentionModal) {
      window.addEventListener('keydown', handleKeyDown)
    }
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [showAttentionModal])

  /**
   * The cycle overview, cached. Every admin lands here, and the useAsync it
   * replaced refetched the whole funnel on each visit — including every bounce
   * back to home between screens. Within staleTime that now reuses what was
   * loaded; after it, the cached overview shows while a fresh one loads.
   *
   * Disabled without a cycle (the screen renders its own empty state for
   * that), so isLoading rather than isPending.
   */
  const {
    data,
    isLoading: loading,
    error: overviewError,
    refetch,
  } = useQuery({
    queryKey: ['admin-overview', cycle?.id],
    queryFn: (): Promise<AdminOverview> => getAdminOverview(cycle!.id),
    enabled: !!cycle,
  })
  // The error card renders this as text; useQuery hands back an Error.
  const error = overviewError
    ? overviewError instanceof Error ? overviewError.message : 'Something went wrong.'
    : null

  if (cycleLoading || (loading && !data)) {
    return (
      <Card className="mx-auto w-full max-w-4xl p-8">
        <Spinner label="Loading overview…" />
      </Card>
    )
  }

  if (!cycle) {
    return (
      <Card className="mx-auto w-full max-w-4xl p-8">
        <EmptyState
          title="No cycle selected"
          hint="Pick a cycle to see its overview."
        />
        <div className="mt-4 flex justify-center">
          <Link
            to="/cycles"
            className="inline-flex items-center gap-1.5 rounded-lg bg-bruin-600 px-4 py-2 text-sm font-medium text-white hover:bg-bruin-700"
          >
            Go to cycles
            <ArrowRightIcon />
          </Link>
        </div>
      </Card>
    )
  }

  if (error) {
    return (
      <Card className="mx-auto w-full max-w-4xl p-8">
        <div className="text-center">
          <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-danger-bg text-danger mb-3">
            <span className="text-lg font-bold">!</span>
          </div>
          <h3 className="text-base font-semibold text-slate-900">Failed to load overview</h3>
          <p className="mt-1 text-sm text-slate-500">{error}</p>
          <div className="mt-4">
            <Button variant="secondary" size="sm" onClick={() => refetch()}>
              Retry
            </Button>
          </div>
        </div>
      </Card>
    )
  }

  const overview = data ?? createEmptyOverview()
  const currentStage = cycle.current_stage
  const reviewedPercent =
    overview.in_round > 0 ? Math.round((overview.reviewed / overview.in_round) * 100) : 0

  const displayedAttention = overview.attention.slice(0, 3)
  const decisions = overview.decisions || { advanced: 0, hold: 0, rejected: 0, pending: 0 }
  const totalDecisions =
    decisions.advanced + decisions.hold + decisions.rejected + decisions.pending || 1

  const advancedPct = Math.round((decisions.advanced / totalDecisions) * 100)
  const holdPct = Math.round((decisions.hold / totalDecisions) * 100)
  const rejectedPct = Math.round((decisions.rejected / totalDecisions) * 100)
  const pendingPct = Math.max(0, 100 - advancedPct - holdPct - rejectedPct)

  // One list drives both the segmented bar and its legend, so the two cannot
  // disagree. The bar carries the proportion; the legend carries the counts.
  const decisionRows = [
    { label: 'Advanced', value: decisions.advanced, pct: advancedPct, className: 'bg-success' },
    { label: 'Hold', value: decisions.hold, pct: holdPct, className: 'bg-warning' },
    { label: 'Rejected', value: decisions.rejected, pct: rejectedPct, className: 'bg-danger' },
    { label: 'Pending', value: decisions.pending, pct: pendingPct, className: 'bg-slate-400' },
  ]

  const reviewers = overview.reviewer_breakdown || []
  const reviewRoute = reviewRouteForStage(currentStage, 'admin')

  return (
    // Same content width as the member home, so neither page's boxes run the
    // full width of a wide monitor.
    <div className="mx-auto w-full max-w-4xl space-y-7">
      <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
        {cycle.name} Dashboard
      </h1>

      {/* The one place blockers are listed, with the round's primary action
          alongside them. Review progress lives in the Pipeline card below. */}
      <section>
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-3">
          <SectionLabel className="mb-0">Needs attention</SectionLabel>
          <div className="flex items-center gap-4">
            {overview.attention.length > displayedAttention.length && (
              <button
                type="button"
                onClick={() => setShowAttentionModal(true)}
                className="inline-flex items-center gap-1 text-xs font-semibold text-bruin-800 hover:text-bruin-900 transition hover:underline cursor-pointer"
              >
                View all {overview.attention.length}
                <ArrowRightIcon />
              </button>
            )}
            <Link
              to={reviewRoute}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-bruin-800 px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-bruin-900"
            >
              Review now
              <ArrowRightIcon />
            </Link>
          </div>
        </div>

        {overview.attention.length === 0 ? (
          <Card className="flex items-center gap-3 border-success/30 bg-success-bg px-5 py-4">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-success/15 text-success-fg">
              <CheckIcon className="h-4 w-4" />
            </span>
            <p className="text-sm font-semibold text-success-fg">Nothing needs attention</p>
          </Card>
        ) : (
          <div className="divide-y divide-slate-100 rounded-2xl border border-slate-200/80 bg-white shadow-sm overflow-hidden">
            {displayedAttention.map((item) => (
              <AttentionRow key={item.id || item.key} item={item} />
            ))}
          </div>
        )}
      </section>

      {/* Cycle progression & round phase */}
      <section>
        <SectionLabel>Cycle progress</SectionLabel>
        <RoundTimeline
          cycle={cycle}
          showPhase
          action={
            <Link
              to="/cycles"
              className="inline-flex items-center gap-1 text-xs font-semibold text-bruin-800 hover:text-bruin-900 transition hover:underline"
            >
              Manage cycle
              <ArrowRightIcon />
            </Link>
          }
        />
      </section>

      {currentStage !== 'decision' && (
        <section>
          <SectionLabel>Who's taking part</SectionLabel>
          <RoundSignups cycle={cycle} candidateCount={overview.stage_counts.application} />
        </section>
      )}

      {/* Pipeline & graders */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Pipeline Card */}
        <div className="flex flex-col justify-between rounded-2xl border border-slate-200/80 bg-white p-6 shadow-sm">
          <div>
            <SectionLabel className="mb-2">Pipeline</SectionLabel>
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-900">Review progress</span>
              <span className="text-sm font-bold text-bruin-800 tabular">
                {overview.reviewed} / {overview.in_round}
              </span>
            </div>
            <div className="mt-2.5 h-3 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                className="h-full rounded-full bg-bruin-800 transition-all duration-500"
                style={{ width: `${Math.min(100, reviewedPercent)}%` }}
              />
            </div>

            <div className="mt-6 mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Decisions
            </div>
            <div className="flex h-3 w-full gap-0.5 overflow-hidden rounded-full bg-slate-100">
              {decisionRows
                .filter((row) => row.pct > 0)
                .map((row) => (
                  <div
                    key={row.label}
                    style={{ width: `${row.pct}%` }}
                    className={`${row.className} first:rounded-l-full last:rounded-r-full`}
                    title={`${row.label}: ${row.value}`}
                  />
                ))}
            </div>
          </div>

          <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4 pt-3 border-t border-slate-100">
            {decisionRows.map((row) => (
              <div key={row.label}>
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                  <span className={`h-2 w-2 rounded-full ${row.className}`} />
                  {row.label}
                </div>
                <div className="mt-0.5 text-base font-bold text-slate-900 tabular">{row.value}</div>
              </div>
            ))}
          </div>
        </div>

        {/* Team Health Card */}
        <div className="flex flex-col justify-between rounded-2xl border border-slate-200/80 bg-white p-6 shadow-sm">
          <div>
            <SectionLabel className="mb-2">Graders</SectionLabel>
            {/* Per-grader rows are resume-round only: later rounds are claimed a
                group at a time, so there is no per-grader workload to show. */}
            {currentStage === 'application' ? (
              <>
                {/* One cohort-level line: the rows below only cover the first few, so
                    this says what they cannot. Per-grader state is read off the rows. */}
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold text-slate-900">
                    {overview.graders_active} of {overview.graders_total} started
                  </span>
                  {overview.graders_not_started > 0 && (
                    <span className="text-xs font-bold text-warning-fg">
                      {overview.graders_not_started} not started
                    </span>
                  )}
                </div>

                {reviewers.length > 0 ? (
                  <div className="mt-5 space-y-3.5">
                    {reviewers.slice(0, 4).map((r) => {
                      const pct = r.assigned > 0 ? Math.round((r.completed / r.assigned) * 100) : 100
                      return (
                        <div key={r.id} className="space-y-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-medium text-slate-800 truncate pr-2">{r.name}</span>
                            <span className="tabular text-slate-600 shrink-0">
                              {r.completed} / {r.assigned}
                            </span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                            <div
                              className="h-full rounded-full bg-bruin-800 transition-all duration-300"
                              style={{ width: `${Math.min(100, pct)}%` }}
                            />
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <div className="flex flex-col items-center justify-center py-6 text-center text-xs text-slate-400">
                    <p className="font-medium text-slate-600">No assignments in this round yet.</p>
                  </div>
                )}
              </>
            ) : (
              <div className="mt-1 space-y-2">
                {currentStage !== 'decision' && (
                  <p className="text-sm font-semibold text-slate-900">
                    <span className="tabular">{overview.total_reviews}</span> review
                    {overview.total_reviews === 1 ? '' : 's'} submitted this round
                  </p>
                )}
                <p className="text-xs leading-relaxed text-slate-500">
                  Per-grader progress is tracked for the resume round only 😭. But you
                  can still see the total number of reviewers who have submitted something 😊.
                </p>
              </div>
            )}
          </div>

          {/* Grader Progress only exists for the resume round (see Scoreboard). */}
          {currentStage === 'application' && (
            <div className="mt-4 pt-3 border-t border-slate-100 flex justify-end">
              <Link
                to="/scoreboard"
                className="inline-flex items-center gap-1 text-xs font-semibold text-bruin-800 hover:text-bruin-900 transition hover:underline"
              >
                Open graders
                <ArrowRightIcon />
              </Link>
            </div>
          )}
        </div>
      </div>

      {/* Headcount per stage. Where the cycle currently sits is the Cycle
          progress box's job, so these read uniformly. */}
      <section>
        <SectionLabel>Stages</SectionLabel>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {COHORT_STAGES.map((stage) => (
            <Link
              key={stage}
              to={`/applicants?stage=${stage}`}
              className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-3 text-slate-900 transition-all hover:border-slate-300 hover:shadow-md"
            >
              <span className="text-[11px] font-semibold text-slate-500">
                {STAGE_LABELS[stage]}
              </span>
              <div className="mt-1.5">
                <span className="text-lg font-bold text-slate-900">
                  {overview.stage_counts[stage] || 0}
                </span>
                <span className="ml-1.5 text-[11px] text-slate-500">candidates</span>
              </div>
            </Link>
          ))}
        </div>
      </section>

      {/* All Attention Items Modal */}
      {showAttentionModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4"
          onClick={() => setShowAttentionModal(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="all-attention-items-title"
        >
          <div
            className="relative w-full max-w-2xl rounded-2xl bg-white p-6 shadow-2xl border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <h3 id="all-attention-items-title" className="font-display text-xl font-bold text-slate-900">
                All attention items
              </h3>
              <button
                type="button"
                onClick={() => setShowAttentionModal(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition cursor-pointer"
                aria-label="Close"
              >
                <span className="text-xl font-bold leading-none">&times;</span>
              </button>
            </div>

            <div className="mt-4 max-h-[60vh] overflow-y-auto divide-y divide-slate-100 rounded-xl border border-slate-200">
              {overview.attention.map((item) => (
                <AttentionRow
                  key={item.id || item.key}
                  item={item}
                  onNavigate={() => setShowAttentionModal(false)}
                />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/** One blocker row. Shared by the dashboard list and the "view all" modal. */
function AttentionRow({
  item,
  onNavigate,
}: {
  item: AdminOverview['attention'][number]
  onNavigate?: () => void
}) {
  const isWarn =
    item.tone === 'warn' || item.severity === 'warning' || item.severity === 'error'

  return (
    <Link
      to={item.to || item.action_url || '/scoreboard'}
      onClick={onNavigate}
      className="flex items-center justify-between p-4 transition-colors hover:bg-slate-50/80"
    >
      <div className="flex items-center gap-3.5 min-w-0 pr-4">
        <span
          className={`h-2.5 w-2.5 shrink-0 rounded-full ${isWarn ? 'bg-warning' : 'bg-success'}`}
          aria-hidden
        />
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-slate-900">{item.title}</p>
          <p className="truncate text-xs text-slate-500">{item.description || item.detail}</p>
        </div>
      </div>
      <span
        className={`inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full px-2.5 text-xs font-bold ${
          isWarn
            ? 'border border-warning/30 bg-warning-bg text-warning-fg'
            : 'border border-success/30 bg-success-bg text-success-fg'
        }`}
      >
        {item.count}
      </span>
    </Link>
  )
}

function SectionLabel({
  children,
  className = 'mb-3',
}: {
  children: React.ReactNode
  className?: string
}) {
  return (
    <h2 className={`text-[11px] font-bold uppercase tracking-wider text-slate-500 ${className}`}>
      {children}
    </h2>
  )
}

function createEmptyOverview(): AdminOverview {
  return {
    applicants: 0,
    in_round: 0,
    reviewed: 0,
    awaiting_review: 0,
    undecided: 0,
    graders_total: 0,
    graders_active: 0,
    graders_not_started: 0,
    graders_behind: 0,
    total_reviews: 0,
    drafts: 0,
    stage_counts: {
      application: 0,
      coffee_chat: 0,
      group_showcase: 0,
      decision: 0,
    },
    attention: [],
    decisions: {
      advanced: 0,
      hold: 0,
      rejected: 0,
      pending: 0,
    },
    reviewer_breakdown: [],
  }
}

