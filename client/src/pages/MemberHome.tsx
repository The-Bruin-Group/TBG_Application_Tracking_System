import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  gradingQueueQuery,
  myReviewsQuery,
  pairwiseQueueQuery,
  roundCategoriesQuery,
} from '../lib/queries'
import { useAuthedSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import { isLiveRound, reviewRouteForStage, roundLabel } from '../types'
import { failedLoads } from '../lib/failedLoads'
import { roundBrief, summarizeMemberQueue, type MemberQueueStats } from '../lib/memberQueue'
import Steps, { PhaseList, seasonSteps } from '../components/Steps'
import { YourInterviews } from '../components/interviews/YourInterviews'
import RoundSignups from '../components/RoundSignups'
import { buttonClass, Card, formatDate, LoadError, Meter, SectionHeading, Spinner } from '../components/ui'

/**
 * Club member landing screen: how much of the round's work is done and the one
 * button that continues it, with where the season is beside it. The button goes
 * to comparisons in the resume round and to grading after it.
 */
export default function MemberHome() {
  const { user, role } = useAuthedSession()
  const { activeCycle, cycle: viewedCycle, loading: cycleLoading } = useCycle()

  // Members always operate on the active live cycle
  const cycle = activeCycle ?? viewedCycle
  const stage = cycle?.current_stage ?? null

  /**
   * The progress card's reads go through the same keys as the screens the
   * card links to (lib/queries.ts), so landing here after reviewing — or
   * opening the queue from here — reuses one copy instead of fetching it
   * twice. That matters most in the application round: the pairwise queue
   * carries every pair's essays and resume links, and this card used to
   * download all of it on every visit just to count the pairs.
   *
   * Each read is enabled only in the round that uses it, and disabled (never
   * resolved to []) otherwise, since an empty answer under a shared key would
   * blank the real screen's copy.
   */
  const isPairwiseRound = stage === 'application'
  const isGradedRound = isLiveRound(stage)
  const hasCycle = !!cycle

  // A member's filter is ignored server-side; their own id lands on the same
  // entry the Compare screen uses.
  const pairwise = useQuery({
    ...pairwiseQueueQuery(cycle?.id, user.id, role, user.id),
    enabled: hasCycle && isPairwiseRound,
  })
  const gradingQueue = useQuery({
    ...gradingQueueQuery(cycle?.id, stage, user.id, role),
    enabled: hasCycle && isGradedRound,
  })
  const myReviews = useQuery({
    ...myReviewsQuery(user.id, stage),
    enabled: hasCycle && isGradedRound,
  })
  const categories = useQuery({
    ...roundCategoriesQuery(cycle?.id, stage),
    enabled: hasCycle && isGradedRound,
  })

  const reads = [pairwise, gradingQueue, myReviews, categories]
  const statsLoading = reads.some((q) => q.isLoading)
  const failed = failedLoads<(typeof reads)[number]>(reads)

  const stats = useMemo<MemberQueueStats | null>(() => {
    if (!stage) return null
    if (isPairwiseRound) {
      return pairwise.data ? summarizeMemberQueue(stage, { pairwiseItems: pairwise.data }) : null
    }
    if (isGradedRound) {
      if (!gradingQueue.data || !myReviews.data || !categories.data) return null
      return summarizeMemberQueue(stage, {
        apps: gradingQueue.data,
        reviews: myReviews.data,
        categoryKeys: categories.data.map((c) => c.key),
      })
    }
    return summarizeMemberQueue(stage, {})
  }, [stage, isPairwiseRound, isGradedRound, pairwise.data, gradingQueue.data, myReviews.data, categories.data])

  const heading = (
    <SectionHeading title={`Hi ${user.full_name ? user.full_name.split(' ')[0] : 'there'}`} subtitle={cycle?.name} />
  )

  if (cycleLoading || (statsLoading && !stats)) {
    return (
      <div className="mx-auto w-full max-w-5xl space-y-6">
        {heading}
        <Card className="px-7 py-6">
          <Spinner label="Loading…" />
        </Card>
      </div>
    )
  }

  if (!cycle || !stage) {
    return (
      <div className="mx-auto w-full max-w-5xl space-y-6">
        {heading}
        <Card className="px-7 py-6">
          <h2 className="text-xl font-semibold text-slate-900">Nothing is open right now</h2>
          <p className="mt-1 text-sm text-slate-700">The next season shows up here when it starts.</p>
        </Card>
      </div>
    )
  }

  const { headline, hint, cta } = roundBrief(stage, stats)

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      {heading}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="space-y-6">
          <Card className="px-7 py-6">
            {failed.length > 0 ? (
              <LoadError title="Couldn't load your queue" onRetry={() => failed.forEach((load) => void load.refetch())} />
            ) : (
              <>
                <p className="text-sm text-slate-700">
                  {stage === 'application' ? 'Resume round' : roundLabel(stage)}
                  {cycle.round_ends_at && ` · ends ${formatDate(cycle.round_ends_at)}`}
                </p>
                <h2 className="mt-0.5 text-xl font-semibold text-slate-900">{headline}</h2>
                {stats && stats.assigned > 0 && (
                  <div className="mt-4">
                    <Meter value={stats.done} total={stats.assigned} label={`${stats.done} of ${stats.assigned} done`} />
                  </div>
                )}
                <p className="mt-3.5 text-sm text-slate-700">{hint}</p>
                {cta && (
                  <Link to={reviewRouteForStage(stage, role)} className={`mt-4 ${buttonClass()}`}>
                    {cta}
                  </Link>
                )}
              </>
            )}
          </Card>
          {stage === 'group_showcase' && <YourInterviews cycleId={cycle.id} userId={user.id} />}
          {/* Nothing left to sign up for once the last round is over. */}
          {stage !== 'decision' && <RoundSignups cycle={cycle} />}
        </div>

        <Card className="px-7 py-6">
          <h2 className="mb-4 text-base font-semibold text-slate-900">This season</h2>
          <Steps
            vertical
            steps={seasonSteps(stage, (_, state) =>
              // The Decision round has nothing to grade or deliberate, so no phase.
              state === 'active' && stage !== 'decision' ? { children: <PhaseList phase={cycle.current_phase} /> } : {},
            )}
          />
        </Card>
      </div>
    </div>
  )
}
