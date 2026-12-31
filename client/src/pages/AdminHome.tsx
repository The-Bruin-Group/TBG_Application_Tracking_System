import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { createEmptyOverview, getAdminOverview, type AdminOverview } from '../api/overview'
import { reviewRouteForStage, ROUND_PHASE_LABELS, roundLabel, type RoundPhase } from '../types'
import { useCycle } from '../context/CycleContext'
import RoundSignups from '../components/RoundSignups'
import Steps, { PhaseStrip, seasonSteps } from '../components/Steps'
import {
  buttonClass,
  Card,
  EmptyState,
  formatDate,
  linkClass,
  LoadError,
  Meter,
  SectionHeading,
  Spinner,
} from '../components/ui'

const PHASE_MEANS: Record<RoundPhase, string> = {
  setup: 'Reviewers can’t grade yet.',
  grading: 'Reviewers can submit and change grades.',
  deliberation: 'Grading is locked while the club decides.',
  closed: 'The round is over.',
}

/**
 * The admin landing screen: recruitment funnel status, grading progress,
 * and real-time blockers requiring attention.
 *
 * Scoped to the currently selected recruitment cycle.
 */
export default function AdminHome() {
  const { cycle, loading: cycleLoading } = useCycle()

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
    error,
    refetch,
  } = useQuery({
    queryKey: ['admin-overview', cycle?.id],
    queryFn: (): Promise<AdminOverview> => getAdminOverview(cycle!.id),
    enabled: !!cycle,
  })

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
          <Link to="/cycles" className={buttonClass()}>
            Go to cycles
          </Link>
        </div>
      </Card>
    )
  }

  if (error) {
    return (
      <Card className="mx-auto w-full max-w-4xl p-8">
        <LoadError title="Couldn't load the overview" onRetry={() => void refetch()} />
      </Card>
    )
  }

  const overview = data ?? createEmptyOverview()
  const stage = cycle.current_stage
  const round = roundLabel(stage)
  // The Decision round has nothing to grade or deliberate, so no phase.
  const phase = stage === 'decision' ? null : cycle.current_phase
  const { advanced, pending, rejected } = overview.decisions
  const decisions = [
    { label: stage === 'decision' ? 'Accepted' : 'Advanced', value: advanced, color: 'bg-selected' },
    { label: 'Undecided', value: pending, color: 'bg-gold-500' },
    { label: 'Not selected', value: rejected, color: 'bg-slate-400' },
  ]

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <SectionHeading
        title={cycle.name}
        subtitle={[round, phase && ROUND_PHASE_LABELS[phase], cycle.round_ends_at && `ends ${formatDate(cycle.round_ends_at)}`]
          .filter(Boolean)
          .join(' · ')}
        action={
          <Link to={reviewRouteForStage(stage, 'admin')} className={buttonClass('secondary')}>
            Review now
          </Link>
        }
      />

      <Card className="space-y-5 px-7 py-6">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-xl font-semibold text-slate-900">Where the season is</h2>
          <Link to="/cycles" className={`text-sm ${linkClass}`}>
            Manage cycle
          </Link>
        </div>
        {/* Everyone who got to a round, including anyone cut there or later, so
            the counts hold up once decisions are made. */}
        <Steps
          steps={seasonSteps(stage, (s, state) => {
            const n = overview.reached_counts[s] || 0
            if (state === 'upcoming' && n === 0) return {}
            return {
              note: (
                <Link to={`/applicants?reached=${s}`} className={linkClass}>
                  {n} {n === 1 ? 'person' : 'people'}
                  {state === 'complete' ? ' reached it' : state === 'upcoming' ? ' so far' : ''}
                </Link>
              ),
            }
          })}
        />
        {phase && (
          <div className="space-y-3 border-t border-slate-100 pt-5">
            <p className="text-sm text-slate-700">
              <span className="font-semibold text-slate-900">
                {round} is in {ROUND_PHASE_LABELS[phase]}.
              </span>{' '}
              {PHASE_MEANS[phase]}
            </p>
            <PhaseStrip phase={phase} />
          </div>
        )}
      </Card>

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card className="px-7 py-6">
          <h2 className="text-xl font-semibold text-slate-900">Needs you</h2>
          {overview.attention.length === 0 ? (
            <p className="mt-2 text-sm text-slate-700">Nothing right now.</p>
          ) : (
            <ul className="mt-1.5 divide-y divide-slate-100">
              {overview.attention.map((item, i) => (
                <li key={item.id} className="flex items-center justify-between gap-3 py-3.5 last:pb-0">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900">{item.title}</p>
                    <p className="text-xs text-slate-600">{item.description}</p>
                  </div>
                  <Link to={item.to} className={`shrink-0 ${buttonClass(i === 0 ? 'primary' : 'secondary')}`}>
                    {item.action_label}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="px-7 py-6">
          <h2 className="text-xl font-semibold text-slate-900">Decisions this round</h2>
          <div
            role="img"
            aria-label={decisions.map((d) => `${d.value} ${d.label.toLowerCase()}`).join(', ')}
            className="mt-4 flex h-3 gap-[3px] overflow-hidden rounded-full bg-slate-200"
          >
            {decisions.map((d) => d.value > 0 && <span key={d.label} className={d.color} style={{ flex: d.value }} />)}
          </div>
          <dl className="mt-4 flex flex-wrap gap-x-9 gap-y-3">
            {decisions.map((d) => (
              <div key={d.label}>
                <dt className="flex items-center gap-2 text-sm text-slate-700">
                  <span aria-hidden className={`h-2.5 w-2.5 rounded-[3px] ${d.color}`} />
                  {d.label}
                </dt>
                <dd className="tabular text-xl font-semibold text-slate-900">{d.value}</dd>
              </div>
            ))}
          </dl>
          {stage !== 'decision' && overview.in_round > 0 && (
            <p className="mt-4 text-sm text-slate-700">
              {overview.reviewed} of the {overview.in_round} undecided {overview.in_round === 1 ? 'has' : 'have'}{' '}
              {stage === 'group_showcase' ? 'both reviews' : 'a review'}.{' '}
              <Link to="/applicants?show=undecided" className={linkClass}>
                See who
              </Link>
            </p>
          )}
        </Card>

        {stage !== 'decision' && (
          <>
            <Card className="px-7 py-6">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-xl font-semibold text-slate-900">Graders</h2>
                {/* Grader Progress only exists for the resume round: later
                    rounds are claimed a group at a time. */}
                {stage === 'application' && (
                  <Link to="/scoreboard" className={`text-sm ${linkClass}`}>
                    See all
                  </Link>
                )}
              </div>
              {stage !== 'application' ? (
                <p className="mt-2 text-sm text-slate-700">
                  <span className="font-semibold text-slate-900">
                    {overview.total_reviews} review{overview.total_reviews === 1 ? '' : 's'} submitted
                  </span>{' '}
                  this round. Progress for each grader is only kept in the resume round.
                </p>
              ) : overview.reviewer_breakdown.length === 0 ? (
                <p className="mt-2 text-sm text-slate-700">No comparisons handed out yet.</p>
              ) : (
                <>
                  <p className="mt-0.5 text-sm text-slate-700">
                    {overview.graders_active} of {overview.graders_total} started
                    {overview.graders_behind > 0 && ` · ${overview.graders_behind} still ${overview.graders_behind === 1 ? 'has' : 'have'} some left`}
                  </p>
                  <ul className="mt-1.5 divide-y divide-slate-100">
                    {overview.reviewer_breakdown.slice(0, 5).map((r) => (
                      <li key={r.id} className="flex items-center gap-4 py-3.5 text-sm last:pb-0">
                        <span className="w-28 truncate font-semibold text-slate-900">{r.name}</span>
                        <div className="flex-1">
                          <Meter value={r.completed} total={r.assigned} label={`${r.name}: ${r.completed} of ${r.assigned} done`} />
                        </div>
                        <span className="tabular w-16 text-right text-slate-700">
                          {r.completed} of {r.assigned}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Card>
            <RoundSignups cycle={cycle} candidateCount={overview.stage_counts.application} />
          </>
        )}
      </div>
    </div>
  )
}
