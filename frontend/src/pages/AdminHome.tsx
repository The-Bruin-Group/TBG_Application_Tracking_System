import { Link } from 'react-router-dom'
import { getAdminOverview, type AdminOverview, type OverviewAttentionItem } from '../api/overview'
import { COHORT_STAGES, STAGE_LABELS } from '../types'
import { useCycle } from '../context/CycleContext'
import { useAsync } from '../components/useAsync'
import RoundTimeline from '../components/RoundTimeline'
import { Button, Card, EmptyState, Spinner } from '../components/ui'

/**
 * The admin landing screen: recruitment funnel status, grading progress,
 * and real-time blockers requiring attention.
 *
 * Scoped to the currently selected recruitment cycle.
 */
export default function AdminHome() {
  const { cycle, loading: cycleLoading } = useCycle()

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
            className="rounded-lg bg-bruin-600 px-4 py-2 text-sm font-medium text-white hover:bg-bruin-700"
          >
            Go to Cycle Management →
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
    overview.in_round > 0
      ? Math.round((overview.reviewed / overview.in_round) * 100)
      : 0

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            {cycle.name} Dashboard
          </h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Live overview of candidate progression, reviewer coverage, and active blockers.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Link
            to="/applicants"
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50"
          >
            View Applicants
          </Link>
          <Link
            to="/scoreboard"
            className="rounded-lg bg-bruin-600 px-3.5 py-2 text-sm font-medium text-white shadow-sm hover:bg-bruin-700"
          >
            Reviewer Scoreboard →
          </Link>
        </div>
      </div>

      {/* Funnel Metrics */}
      <section>
        <SectionLabel>Recruitment Funnel at a glance</SectionLabel>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Stat
            label="Total Applicants"
            value={overview.applicants}
            caption="Active applicants in cycle"
            accent="bruin"
          />
          <Stat
            label="Live in Round"
            value={overview.in_round}
            caption={`In ${STAGE_LABELS[currentStage]}`}
            accent="emerald"
          />
          <Stat
            label="Reviewed This Round"
            value={overview.reviewed}
            caption={`${reviewedPercent}% of live round (${overview.awaiting_review} awaiting)`}
            accent={overview.awaiting_review === 0 && overview.in_round > 0 ? 'emerald' : 'amber'}
          />
          <Stat
            label="Undecided Candidates"
            value={overview.undecided}
            caption="Funnel pipeline remaining"
            accent="bruin"
          />
        </div>
      </section>

      {/* Stage Breakdown Funnel */}
      <section>
        <SectionLabel>Stage Breakdown</SectionLabel>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {COHORT_STAGES.map((stage) => {
            // Group Showcase and Final Round are one cohort card; highlight it
            // while the club runs either interview event.
            const currentCohort =
              currentStage === 'final_round' ? 'group_showcase' : currentStage
            const isCurrent = stage === currentCohort
            const count = overview.stage_counts[stage] || 0
            return (
              <Link
                key={stage}
                to="/applicants"
                className={`flex flex-col justify-between rounded-xl border p-4 transition-all hover:shadow-md ${
                  isCurrent
                    ? 'border-bruin-500 bg-bruin-50/50 ring-1 ring-bruin-500'
                    : 'border-slate-200 bg-white hover:border-slate-300'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-500">
                    {STAGE_LABELS[stage]}
                  </span>
                  {isCurrent && (
                    <span className="inline-flex items-center rounded-full bg-bruin-600 px-2 py-0.5 text-[10px] font-bold text-white uppercase tracking-wider">
                      Current
                    </span>
                  )}
                </div>
                <div className="mt-3">
                  <span className="text-2xl font-bold text-slate-900">{count}</span>
                  <span className="ml-1.5 text-xs text-slate-500">candidates</span>
                </div>
              </Link>
            )
          })}
        </div>
      </section>

      {/* Round Timeline */}
      <section>
        <SectionLabel>Round Timeline & Progression</SectionLabel>
        <RoundTimeline
          cycle={cycle}
          action={
            <Link
              to="/cycles"
              className="text-sm font-medium text-bruin-600 hover:underline"
            >
              Manage cycle & advance round →
            </Link>
          }
        />
      </section>

      {/* Grading Coverage */}
      <section>
        <div className="mb-3 flex items-center justify-between">
          <SectionLabel className="mb-0">Grading Coverage & Velocity</SectionLabel>
          <Link
            to="/scoreboard"
            className="text-xs font-semibold text-bruin-600 hover:underline"
          >
            Open Scoreboard →
          </Link>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Stat
            label="Active Graders"
            value={overview.graders_active}
            caption={`of ${overview.graders_total} assigned team members`}
            accent="emerald"
          />
          <Stat
            label="Reviews Submitted"
            value={overview.total_reviews}
            caption={
              overview.graders_active > 0
                ? `Avg ${(overview.total_reviews / overview.graders_active).toFixed(1)} per active grader`
                : 'No reviews submitted yet'
            }
            accent="bruin"
          />
          <Stat
            label="Graders Behind"
            value={overview.graders_behind}
            caption={
              overview.graders_not_started > 0
                ? `${overview.graders_not_started} not yet started`
                : 'All graders have started'
            }
            accent={overview.graders_behind > 0 ? 'amber' : 'emerald'}
          />
          <Stat
            label="Draft Reviews"
            value={overview.drafts}
            caption={
              overview.drafts > 0
                ? 'Unsubmitted evaluations'
                : 'Zero unsubmitted drafts'
            }
            accent={overview.drafts > 0 ? 'amber' : 'emerald'}
          />
        </div>
      </section>

      {/* Needs Attention Alert List */}
      <section>
        <SectionLabel>Needs Attention & Round Blockers</SectionLabel>
        {overview.attention.length === 0 ? (
          <Card className="flex items-center gap-3 border-l-4 border-l-emerald-500 bg-emerald-50/40 px-5 py-4">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-sm font-bold text-emerald-700">
              ✓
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
          <ul className="space-y-3">
            {overview.attention.map((item) => (
              <AttentionRow key={item.id || item.key} item={item} />
            ))}
          </ul>
        )}
      </section>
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
    <h2 className={`text-[11px] font-semibold uppercase tracking-wider text-slate-500 ${className}`}>
      {children}
    </h2>
  )
}

const ACCENTS = {
  bruin: 'border-l-bruin-600',
  emerald: 'border-l-emerald-500',
  amber: 'border-l-amber-400',
} as const

function Stat({
  label,
  value,
  caption,
  accent,
}: {
  label: string
  value: number
  caption?: string
  accent: keyof typeof ACCENTS
}) {
  return (
    <Card className={`border-l-4 px-5 py-4 ${ACCENTS[accent]}`}>
      <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
        {label}
      </div>
      <div className="mt-1 text-3xl font-semibold text-slate-900">{value}</div>
      {caption && <div className="mt-0.5 text-xs text-slate-500">{caption}</div>}
    </Card>
  )
}

function AttentionRow({ item }: { item: OverviewAttentionItem }) {
  const isWarn = item.severity === 'warning' || item.severity === 'error' || (item.tone === 'warn' && item.count > 0)
  const toUrl = item.action_url || item.to || '/scoreboard'

  return (
    <li>
      <Link
        to={toUrl}
        className={`flex items-center justify-between gap-4 rounded-xl border border-slate-200 border-l-4 bg-white px-5 py-4 shadow-sm transition-all hover:bg-slate-50 hover:shadow-md ${
          isWarn ? 'border-l-amber-400' : 'border-l-emerald-500'
        }`}
      >
        <div>
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-slate-900">{item.title}</span>
            {item.action_label && (
              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                {item.action_label}
              </span>
            )}
          </div>
          <span className="mt-0.5 block text-xs text-slate-500">
            {item.description || item.detail}
          </span>
        </div>
        <span
          className={`inline-flex h-7 min-w-7 shrink-0 items-center justify-center rounded-full px-2.5 text-sm font-semibold ${
            isWarn ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-700'
          }`}
        >
          {item.count}
        </span>
      </Link>
    </li>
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
  }
}
