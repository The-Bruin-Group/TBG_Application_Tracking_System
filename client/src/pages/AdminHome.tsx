import { useState, useEffect } from 'react'
import { Link } from 'react-router-dom'
import { getAdminOverview, type AdminOverview } from '../api/overview'
import { COHORT_STAGES, STAGE_LABELS } from '../types'
import { useCycle } from '../context/CycleContext'
import { useAsync } from '../components/useAsync'
import RoundTimeline from '../components/RoundTimeline'
import RoundPhaseIndicator from '../components/RoundPhaseIndicator'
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

  const { data, loading, error, refetch } = useAsync<AdminOverview>(
    () => (cycle ? getAdminOverview(cycle.id) : Promise.resolve(createEmptyOverview())),
    [cycle?.id],
  )

  if (cycleLoading || (loading && !data)) {
    return (
      <Card className="p-8">
        <Spinner label="Loading recruitment overview..." />
      </Card>
    )
  }

  if (!cycle) {
    return (
      <Card className="p-8">
        <EmptyState
          title="No Recruitment Cycle Selected"
          hint="Create a new recruitment cycle or activate an existing one to view live overview metrics."
        />
        <div className="mt-4 flex justify-center">
          <Link
            to="/cycles"
            className="inline-flex items-center gap-1.5 rounded-lg bg-bruin-600 px-4 py-2 text-sm font-medium text-white hover:bg-bruin-700"
          >
            Go to Cycles
            <ArrowRightIcon />
          </Link>
        </div>
      </Card>
    )
  }

  if (error) {
    return (
      <Card className="p-8">
        <div className="text-center">
          <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-red-100 text-red-600 mb-3">
            <span className="text-lg font-bold">!</span>
          </div>
          <h3 className="text-base font-semibold text-slate-900">Failed to load overview</h3>
          <p className="mt-1 text-sm text-slate-500">{error}</p>
          <div className="mt-4">
            <Button variant="secondary" size="sm" onClick={refetch}>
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

  const topAttention = overview.attention[0]
  const displayedAttention = overview.attention.slice(0, 3)
  const decisions = overview.decisions || { advanced: 0, hold: 0, rejected: 0, pending: 0 }
  const totalDecisions =
    decisions.advanced + decisions.hold + decisions.rejected + decisions.pending || 1

  const advancedPct = Math.round((decisions.advanced / totalDecisions) * 100)
  const holdPct = Math.round((decisions.hold / totalDecisions) * 100)
  const rejectedPct = Math.round((decisions.rejected / totalDecisions) * 100)
  const pendingPct = Math.max(0, 100 - advancedPct - holdPct - rejectedPct)

  const reviewers = overview.reviewer_breakdown || []

  return (
    <div className="space-y-7">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            {cycle.name} Dashboard
          </h1>
        </div>
        <div className="flex items-center gap-3">
          <Link
            to="/applicants"
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50 transition"
          >
            View Applicants
          </Link>
          <Link
            to="/scoreboard"
            className="inline-flex items-center gap-1.5 rounded-lg bg-bruin-800 px-3.5 py-2 text-sm font-medium text-white shadow-sm hover:bg-bruin-900 transition"
          >
            Graders
            <ArrowRightIcon />
          </Link>
        </div>
      </div>

      {/* 1. Priority Hero Card */}
      <div className="flex flex-col justify-between gap-6 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-sm md:flex-row md:items-center">
        <div className="max-w-xl space-y-1.5">
          <span className="text-[11px] font-bold uppercase tracking-wider text-bruin-800">
            Needs Attention
          </span>
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            {topAttention ? topAttention.title : 'All queues on schedule'}
          </h2>
          <p className="text-xs text-slate-500">
            {topAttention
              ? `${topAttention.description} ${topAttention.detail}`
              : 'No pending blockers across candidate review queues or grader velocity.'}
          </p>
        </div>

        <div className="flex flex-col items-start gap-3 border-t border-slate-100 pt-4 md:items-end md:border-t-0 md:pt-0">
          <div className="text-left md:text-right">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Round Progress
            </div>
            <div className="font-display text-3xl font-extrabold text-bruin-800">
              {reviewedPercent}%
            </div>
            <div className="text-xs text-slate-500">
              {overview.reviewed} of {overview.in_round} reviewed
            </div>
          </div>
          <Link
            to={
              topAttention?.to || (currentStage === 'application' ? '/compare' : '/grade')
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-bruin-800 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-bruin-900"
          >
            Review now
            <ArrowRightIcon />
          </Link>
        </div>
      </div>

      {/* 2. Needs Attention List (Max 3 items on dashboard) */}
      <section>
        <div className="mb-2.5 flex items-center justify-between">
          <SectionLabel className="mb-0">Needs Attention</SectionLabel>
          {overview.attention.length > 0 && (
            <button
              type="button"
              onClick={() => setShowAttentionModal(true)}
              className="inline-flex items-center gap-1 text-xs font-semibold text-bruin-800 hover:text-bruin-900 transition hover:underline cursor-pointer"
            >
              View all {overview.attention.length} items
              <ArrowRightIcon />
            </button>
          )}
        </div>

        {overview.attention.length === 0 ? (
          <Card className="flex items-center gap-3 border-emerald-200 bg-emerald-50/40 px-5 py-4">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
              <CheckIcon className="h-4 w-4" />
            </span>
            <div>
              <p className="text-sm font-semibold text-emerald-900">
                All clear — no pending blockers
              </p>
              <p className="text-xs text-emerald-700">
                Review queues are progressing on schedule without unassigned candidates or delinquent graders.
              </p>
            </div>
          </Card>
        ) : (
          <div className="divide-y divide-slate-100 rounded-2xl border border-slate-200/80 bg-white shadow-sm overflow-hidden">
            {displayedAttention.map((item) => {
              const isWarn = item.tone === 'warn' || item.severity === 'warning' || item.severity === 'error'
              return (
                <Link
                  key={item.id || item.key}
                  to={item.to || item.action_url || '/scoreboard'}
                  className="flex items-center justify-between p-4 transition-colors hover:bg-slate-50/80"
                >
                  <div className="flex items-center gap-3.5 min-w-0 pr-4">
                    <span
                      className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                        isWarn ? 'bg-amber-500' : 'bg-emerald-500'
                      }`}
                      aria-hidden
                    />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-slate-900">
                        {item.title}
                      </p>
                      <p className="truncate text-xs text-slate-500">
                        {item.description || item.detail}
                      </p>
                    </div>
                  </div>
                  <span
                    className={`inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full px-2.5 text-xs font-bold ${
                      isWarn
                        ? 'border border-amber-200 bg-amber-50 text-amber-800'
                        : 'border border-emerald-200 bg-emerald-50 text-emerald-800'
                    }`}
                  >
                    {item.count}
                  </span>
                </Link>
              )
            })}
          </div>
        )}
      </section>

      {/* 3. Pipeline & Team Health Analytics Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Pipeline Card */}
        <div className="flex flex-col justify-between rounded-2xl border border-slate-200/80 bg-white p-6 shadow-sm">
          <div>
            <SectionLabel className="mb-2">Pipeline</SectionLabel>
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-900">Review progress</span>
              <span className="text-sm font-bold text-bruin-800 tabular">
                {overview.reviewed} / {overview.in_round} ({reviewedPercent}%)
              </span>
            </div>
            <div className="mt-2.5 h-3 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                className="h-full rounded-full bg-bruin-800 transition-all duration-500"
                style={{ width: `${Math.min(100, reviewedPercent)}%` }}
              />
            </div>

            <div className="mt-6 mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Decision Outcomes
            </div>
            {/* Multi-segment outcomes bar */}
            <div className="flex h-3 w-full gap-0.5 overflow-hidden rounded-full bg-slate-100">
              {advancedPct > 0 && (
                <div
                  style={{ width: `${advancedPct}%` }}
                  className="bg-emerald-600 first:rounded-l-full last:rounded-r-full"
                  title={`Advanced: ${decisions.advanced}`}
                />
              )}
              {holdPct > 0 && (
                <div
                  style={{ width: `${holdPct}%` }}
                  className="bg-amber-500 first:rounded-l-full last:rounded-r-full"
                  title={`Hold: ${decisions.hold}`}
                />
              )}
              {rejectedPct > 0 && (
                <div
                  style={{ width: `${rejectedPct}%` }}
                  className="bg-danger first:rounded-l-full last:rounded-r-full"
                  title={`Rejected: ${decisions.rejected}`}
                />
              )}
              {pendingPct > 0 && (
                <div
                  style={{ width: `${pendingPct}%` }}
                  className="bg-slate-400 first:rounded-l-full last:rounded-r-full"
                  title={`Pending: ${decisions.pending}`}
                />
              )}
            </div>
          </div>

          <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4 pt-3 border-t border-slate-100">
            <div>
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                <span className="h-2 w-2 rounded-full bg-emerald-600" />
                Advanced
              </div>
              <div className="mt-0.5 text-base font-bold text-slate-900">
                {decisions.advanced}{' '}
                <span className="text-[11px] font-normal text-slate-400 tabular">
                  {advancedPct}%
                </span>
              </div>
            </div>
            <div>
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                <span className="h-2 w-2 rounded-full bg-amber-500" />
                Hold
              </div>
              <div className="mt-0.5 text-base font-bold text-slate-900">
                {decisions.hold}{' '}
                <span className="text-[11px] font-normal text-slate-400 tabular">
                  {holdPct}%
                </span>
              </div>
            </div>
            <div>
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                <span className="h-2 w-2 rounded-full bg-danger" />
                Rejected
              </div>
              <div className="mt-0.5 text-base font-bold text-slate-900">
                {decisions.rejected}{' '}
                <span className="text-[11px] font-normal text-slate-400 tabular">
                  {rejectedPct}%
                </span>
              </div>
            </div>
            <div>
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                <span className="h-2 w-2 rounded-full bg-slate-400" />
                Pending
              </div>
              <div className="mt-0.5 text-base font-bold text-slate-900">
                {decisions.pending}{' '}
                <span className="text-[11px] font-normal text-slate-400 tabular">
                  {pendingPct}%
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Team Health Card */}
        <div className="flex flex-col justify-between rounded-2xl border border-slate-200/80 bg-white p-6 shadow-sm">
          <div>
            <SectionLabel className="mb-2">Team Health</SectionLabel>
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-900">
                {overview.graders_active} active <span className="font-normal text-slate-500">of {overview.graders_total} graders</span>
              </span>
              <span className="text-xs font-bold text-amber-600">
                {overview.graders_not_started > 0
                  ? `${overview.graders_not_started} not started`
                  : 'All graders started'}
              </span>
            </div>

            <div className="mt-6 mb-3 text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Grader Progress & Velocity
            </div>

            {reviewers.length > 0 ? (
              <div className="space-y-3.5">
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
                <p className="font-medium text-slate-600">No active assignment queues in this round.</p>
                <p className="mt-0.5">Assigned graders and progress bars will render live here.</p>
              </div>
            )}
          </div>

          <div className="mt-4 pt-3 border-t border-slate-100 flex justify-end">
            <Link
              to="/scoreboard"
              className="inline-flex items-center gap-1 text-xs font-semibold text-bruin-800 hover:text-bruin-900 transition hover:underline"
            >
              Open full graders dashboard
              <ArrowRightIcon />
            </Link>
          </div>
        </div>
      </div>

      {/* 4. Stage Breakdown */}
      <section>
        <SectionLabel>Stage Breakdown</SectionLabel>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {COHORT_STAGES.map((stage) => {
            const currentCohort =
              currentStage === 'final_round' ? 'group_showcase' : currentStage
            const isCurrent = stage === currentCohort
            const count = overview.stage_counts[stage] || 0
            return (
              <Link
                key={stage}
                to={`/applicants?stage=${stage}`}
                className={`flex flex-col justify-between rounded-xl border p-3 transition-all hover:shadow-md ${
                  isCurrent
                    ? 'border-bruin-800 bg-bruin-800 text-white shadow-sm ring-1 ring-bruin-800'
                    : 'border-slate-200 bg-white text-slate-900 hover:border-slate-300'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span
                    className={`text-[11px] font-semibold ${
                      isCurrent ? 'text-white' : 'text-slate-500'
                    }`}
                  >
                    {STAGE_LABELS[stage]}
                  </span>
                  {isCurrent && (
                    <span className="inline-flex items-center rounded-full bg-white/20 px-2 py-0.5 text-[10px] font-bold text-white uppercase tracking-wider">
                      Current
                    </span>
                  )}
                </div>
                <div className="mt-1.5">
                  <span
                    className={`text-lg font-bold ${
                      isCurrent ? 'text-white' : 'text-slate-900'
                    }`}
                  >
                    {count}
                  </span>
                  <span
                    className={`ml-1.5 text-[11px] ${
                      isCurrent ? 'text-white/80' : 'text-slate-500'
                    }`}
                  >
                    candidates
                  </span>
                </div>
              </Link>
            )
          })}
        </div>
      </section>

      {/* 5. Round Timeline */}
      <section>
        <SectionLabel>Round Timeline</SectionLabel>
        <RoundPhaseIndicator phase={cycle.current_phase} />
        <RoundTimeline
          cycle={cycle}
          action={
            <Link
              to="/cycles"
              className="inline-flex items-center gap-1 text-xs font-semibold text-bruin-800 hover:text-bruin-900 transition hover:underline"
            >
              Manage cycle & advance round
              <ArrowRightIcon />
            </Link>
          }
        />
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
              {overview.attention.map((item) => {
                const isWarn = item.tone === 'warn' || item.severity === 'warning' || item.severity === 'error'
                return (
                  <Link
                    key={item.id || item.key}
                    to={item.to || item.action_url || '/scoreboard'}
                    onClick={() => setShowAttentionModal(false)}
                    className="flex items-center justify-between p-4 transition-colors hover:bg-slate-50/80"
                  >
                    <div className="flex items-center gap-3.5 min-w-0 pr-4">
                      <span
                        className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                          isWarn ? 'bg-amber-500' : 'bg-emerald-500'
                        }`}
                        aria-hidden
                      />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-slate-900">
                          {item.title}
                        </p>
                        <p className="truncate text-xs text-slate-500">
                          {item.description || item.detail}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full px-2.5 text-xs font-bold ${
                        isWarn
                          ? 'border border-amber-200 bg-amber-50 text-amber-800'
                          : 'border border-emerald-200 bg-emerald-50 text-emerald-800'
                      }`}
                    >
                      {item.count}
                    </span>
                  </Link>
                )
              })}
            </div>
          </div>
        </div>
      )}
    </div>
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

