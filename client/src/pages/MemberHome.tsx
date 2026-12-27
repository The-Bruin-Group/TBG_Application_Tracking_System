import { useMemo, type ReactNode } from 'react'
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
import type { Stage } from '../types'
import { STAGE_LABELS, isLiveRound, reviewRouteForStage } from '../types'
import { summarizeMemberQueue, type MemberQueueStats } from '../lib/memberQueue'
import RoundTimeline from '../components/RoundTimeline'
import { YourInterviews } from '../components/interviews/YourInterviews'
import RoundSignups from '../components/RoundSignups'
import { Button, Spinner } from '../components/ui'

/**
 * Club member landing screen. A welcome box with the round's single starting
 * action, and below it where the cycle stands. Where the button goes is the
 * round's own answer — comparisons during the application round, the group
 * picker for the interview rounds, the queue for the final round. The queue is
 * fetched only to tell a finished reviewer apart from a starting one, which is
 * the difference between "Get started" and "Review your comparisons".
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
  const failed = reads.find((q) => q.error)?.error
  const error = failed ? (failed instanceof Error ? failed.message : 'Something went wrong.') : null
  const refetch = () => {
    for (const q of reads) if (q.error) q.refetch()
  }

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

  const name = user.full_name ? user.full_name.split(' ')[0] : 'Member'

  if (cycleLoading || (statsLoading && !stats)) {
    return (
      <Centered name={name}>
        <WelcomeBox>
          <Spinner label="Loading…" />
        </WelcomeBox>
      </Centered>
    )
  }

  if (!cycle || !stage) {
    return (
      <Centered name={name}>
        <WelcomeBox>
          <p className="text-lg font-semibold text-slate-900">No active cycle</p>
          <p className="mt-1 text-sm text-slate-500">Nothing is open for review right now.</p>
        </WelcomeBox>
      </Centered>
    )
  }

  if (error) {
    return (
      <Centered name={name}>
        <WelcomeBox>
          <p className="text-lg font-semibold text-slate-900">Couldn't load your queue</p>
          <p className="mt-1 text-sm text-slate-500">{error}</p>
          <div className="mt-5">
            <Button variant="secondary" onClick={refetch}>
              Retry
            </Button>
          </div>
        </WelcomeBox>
      </Centered>
    )
  }

  const caughtUp = (stats?.remaining ?? 0) === 0
  const { headline, hint, cta } = roundBrief(stage, caughtUp)

  return (
    <Centered name={name}>
      <WelcomeBox>
        <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
          {cycle.name}
        </p>

        <h1 className="mt-2 font-display text-2xl font-bold tracking-tight text-slate-900">
          {headline}
        </h1>

        {hint && <p className="mx-auto mt-2 max-w-sm text-sm text-slate-500">{hint}</p>}

        {cta && (
          <Link
            to={reviewRouteForStage(stage, role)}
            className="mt-6 inline-flex items-center justify-center rounded-xl bg-bruin-800 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-bruin-900"
          >
            {cta}
          </Link>
        )}
      </WelcomeBox>

      <div className="mx-auto w-full max-w-4xl space-y-6">
        {stage === 'final_round' && <YourInterviews cycleId={cycle.id} userId={user.id} />}
        <RoundTimeline cycle={cycle} showPhase />
        {/* Nothing left to sign up for once the last round is over. */}
        {stage !== 'decision' && <RoundSignups cycle={cycle} />}
      </div>
    </Centered>
  )
}

/** Greeting, welcome card and cycle box, stacked and centred in the blue field. */
function Centered({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex min-h-full flex-col justify-center gap-6">
      <p className="text-center font-display text-lg font-bold tracking-tight text-slate-900">
        <span aria-hidden>Hi </span> {name} 👋 
      </p>
      {children}
    </div>
  )
}

function WelcomeBox({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-lg rounded-2xl border border-slate-200/80 bg-white px-8 py-10 text-center shadow-sm">
      {children}
    </div>
  )
}

/** What this round asks of a member, and the words for it. */
function roundBrief(stage: Stage, caughtUp: boolean) {
  switch (stage) {
    case 'application':
      return {
        headline: 'Welcome to Resume Review',
        hint: caughtUp
          ? 'You have finished every comparison assigned to you.'
          : 'Start your comparisons below.',
        cta: caughtUp ? 'Review your comparisons' : 'Get started',
      }

    case 'coffee_chat':
    case 'group_showcase':
      return {
        headline: `Welcome to ${STAGE_LABELS[stage]}`,
        hint: caughtUp
          ? 'You have reviewed everyone assigned to you.'
          : 'Pick your group first, then start your review.',
        cta: caughtUp ? 'View your groups' : 'Pick your group',
      }

    case 'final_round':
      return {
        headline: `Welcome to ${STAGE_LABELS[stage]}`,
        hint: caughtUp
          ? 'You have reviewed everyone assigned to you.'
          : 'Pick the candidate you are interviewing from the queue, then get started.',
        cta: caughtUp ? 'Review your submissions' : 'Open the queue',
      }

    case 'decision':
      return {
        headline: 'Deliberation round',
        hint: 'There is nothing to review right now.',
        cta: null,
      }
  }
}
