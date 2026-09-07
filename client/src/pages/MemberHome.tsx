import { Link } from 'react-router-dom'
import { listPairwiseQueue } from '../api/pairwise'
import { listGradingQueue, listReviewsForReviewer } from '../api/reviews'
import { getRoundCategories } from '../api/scoring'
import { useAuthedSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import type { Role, Stage } from '../types'
import { STAGE_LABELS, reviewRouteForStage } from '../types'
import { summarizeMemberQueue, type MemberQueueStats } from '../lib/memberQueue'
import { useAsync } from '../components/useAsync'
import RoundTimeline from '../components/RoundTimeline'
import { ArrowRightIcon } from '../components/icons'
import { Button, Card, EmptyState, ProgressBar, Spinner } from '../components/ui'

/**
 * Club member landing screen: recruitment cycle status, personal evaluation queue,
 * and quick access to grading or pairwise comparison surfaces.
 */
export default function MemberHome() {
  const { user, role } = useAuthedSession()
  const { activeCycle, cycle: viewedCycle, loading: cycleLoading } = useCycle()

  // Members always operate on the active live cycle
  const cycle = activeCycle ?? viewedCycle

  const stage = cycle?.current_stage ?? null

  const { data: stats, loading: statsLoading, error, refetch } = useAsync<MemberQueueStats>(
    () => {
      if (!cycle || !stage) {
        return Promise.resolve({
          stage: 'application',
          mode: 'pairwise',
          assigned: 0,
          done: 0,
          remaining: 0,
        })
      }
      return fetchMemberQueue(cycle.id, stage, user.id, role)
    },
    [cycle?.id, stage, user.id, role],
  )

  if (cycleLoading || (statsLoading && !stats)) {
    return (
      <Card className="p-8">
        <Spinner label="Loading your queue…" />
      </Card>
    )
  }

  if (!cycle) {
    return (
      <Card className="p-8">
        <EmptyState
          title="No active cycle"
          hint="Nothing is open for review right now."
        />
      </Card>
    )
  }

  if (error) {
    return (
      <Card className="p-8">
        <div className="text-center">
          <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-danger-bg text-danger mb-3">
            <span className="text-lg font-bold">!</span>
          </div>
          <h3 className="text-base font-semibold text-slate-900">Failed to load member queue</h3>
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

  const firstName = user.full_name ? user.full_name.split(' ')[0] : 'Member'
  const isPairwise = stats?.mode === 'pairwise'
  const isDecision = stats?.mode === 'decision'
  const usesGroups = stage === 'coffee_chat' || stage === 'group_showcase'
  const gradeRoute = stage ? reviewRouteForStage(stage, role) : '/grade'
  const assigned = stats?.assigned ?? 0
  const done = stats?.done ?? 0
  const remaining = stats?.remaining ?? 0
  const percentComplete = assigned > 0 ? Math.round((done / assigned) * 100) : 0

  return (
    <div className="space-y-7">
      {/* Welcome Banner */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Welcome back, {firstName}
          </h1>
          <p className="mt-0.5 text-xs text-slate-500">
            {cycle.name} ·{' '}
            <span className="font-semibold text-slate-700">{STAGE_LABELS[cycle.current_stage]}</span>
          </p>
        </div>
        {isPairwise ? (
          <Link
            to="/compare"
            className="inline-flex items-center gap-1.5 rounded-lg bg-bruin-800 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-bruin-900 transition"
          >
            {remaining > 0 ? 'Resume comparisons' : 'View comparisons'}
            <ArrowRightIcon />
          </Link>
        ) : !isDecision ? (
          <Link
            to={gradeRoute}
            className="inline-flex items-center gap-1.5 rounded-lg bg-bruin-800 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-bruin-900 transition"
          >
            {usesGroups
              ? 'Choose a group'
              : remaining > 0
              ? `Grade ${STAGE_LABELS[cycle.current_stage].toLowerCase()}`
              : 'Review submissions'}
            <ArrowRightIcon />
          </Link>
        ) : null}
      </div>

      {/* Hero Queue Summary Card */}
      {!isDecision && (
        <div className="flex flex-col justify-between gap-6 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-sm md:flex-row md:items-center">
          <div className="max-w-xl space-y-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wider text-bruin-800">
              Your queue
            </span>
            <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
              {remaining > 0 ? `${remaining} left to review` : 'All reviews submitted'}
            </h2>
            <p className="text-xs text-slate-500">
              {isPairwise
                ? 'Name-blind — pick the stronger of two applications.'
                : `Score each candidate 1–5 on the ${STAGE_LABELS[cycle.current_stage]} rubric.`}
            </p>
          </div>

          <div className="flex flex-col items-start gap-3 border-t border-slate-100 pt-4 md:items-end md:border-t-0 md:pt-0">
            <div className="text-left md:text-right">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Queue progress
              </div>
              <div className="font-display text-3xl font-extrabold text-bruin-800">
                {percentComplete}%
              </div>
              <div className="text-xs text-slate-500">
                {done} of {assigned} completed
              </div>
            </div>
            {isPairwise ? (
              <Link
                to="/compare"
                className="inline-flex items-center gap-1.5 rounded-lg bg-bruin-800 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-bruin-900"
              >
                {remaining > 0 ? 'Start reviewing' : 'View queue'}
                <ArrowRightIcon />
              </Link>
            ) : (
              <Link
                to={gradeRoute}
                className="inline-flex items-center gap-1.5 rounded-lg bg-bruin-800 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-bruin-900"
              >
                {remaining > 0 ? 'Start reviewing' : 'View queue'}
                <ArrowRightIcon />
              </Link>
            )}
          </div>
        </div>
      )}

      {/* Member Assignment Queue Details */}
      <section>
        <SectionLabel>Your assignments</SectionLabel>
        <Card className="p-6">
          {isDecision ? (
            <div className="py-2">
              <div className="flex items-center gap-2">
                <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-info-bg text-xs font-bold text-info-fg">
                  ℹ
                </span>
                <p className="text-sm font-semibold text-slate-900">
                  Deliberation round — no grading
                </p>
              </div>
              <p className="mt-1 text-xs text-slate-500 pl-8">
                New assignments appear here when the next round opens.
              </p>
            </div>
          ) : assigned === 0 ? (
            <div className="py-2">
              <p className="text-sm font-semibold text-slate-900">
                Nothing assigned to you yet in {STAGE_LABELS[cycle.current_stage]}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Your assignments appear here once an admin distributes them.
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-6">
                <div className="flex items-center gap-8">
                  <BigStat
                    value={remaining}
                    label={isPairwise ? 'comparisons left' : 'left to grade'}
                    accent={remaining > 0 ? 'warning' : 'success'}
                  />
                  <BigStat
                    value={done}
                    label="submitted"
                    muted
                  />
                  <BigStat
                    value={assigned}
                    label={isPairwise ? 'pairs assigned' : 'assigned candidates'}
                    muted
                  />
                </div>
              </div>

              {/* Progress Bar */}
              <div className="space-y-1.5">
                <ProgressBar
                  total={assigned}
                  segments={[
                    {
                      value: done,
                      className: 'bg-success',
                      label: 'Submitted',
                    },
                    {
                      value: remaining,
                      className: 'bg-warning',
                      label: 'Remaining',
                    },
                  ]}
                />
                <div className="flex justify-between text-[11px] text-slate-400 tabular">
                  <span>{done} completed</span>
                  <span>{remaining} remaining</span>
                </div>
              </div>
            </div>
          )}
        </Card>
      </section>

      {/* Cycle Round Timeline */}
      <section>
        <SectionLabel>Cycle progress</SectionLabel>
        <RoundTimeline cycle={cycle} showPhase />
      </section>
    </div>
  )
}

/**
 * Loads member-specific evaluation queue from live Supabase tables.
 */
async function fetchMemberQueue(
  cycleId: string,
  stage: Stage,
  userId: string,
  role: Role,
): Promise<MemberQueueStats> {
  if (stage === 'application') {
    const queue = await listPairwiseQueue(cycleId, userId, role)
    return summarizeMemberQueue(stage, { pairwiseItems: queue })
  }

  if (
    stage === 'coffee_chat' ||
    stage === 'group_showcase' ||
    stage === 'final_round'
  ) {
    const [apps, reviews, categories] = await Promise.all([
      listGradingQueue(cycleId, stage, userId, role),
      listReviewsForReviewer(userId, stage),
      getRoundCategories(cycleId, stage),
    ])

    return summarizeMemberQueue(stage, {
      apps,
      reviews,
      categoryKeys: categories.map((c) => c.key),
    })
  }

  return summarizeMemberQueue(stage, {})
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
      {children}
    </h2>
  )
}

function BigStat({
  value,
  label,
  muted = false,
  accent,
}: {
  value: number
  label: string
  muted?: boolean
  accent?: 'success' | 'warning' | 'bruin'
}) {
  const colorClass = accent
    ? accent === 'success'
      ? 'text-success-fg'
      : accent === 'warning'
      ? 'text-warning-fg'
      : 'text-bruin-600'
    : muted
    ? 'text-slate-400'
    : 'text-slate-900'

  return (
    <div>
      <div className={`text-3xl font-bold ${colorClass}`}>{value}</div>
      <div className="text-xs text-slate-500 mt-0.5">{label}</div>
    </div>
  )
}
