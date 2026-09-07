import type { ReactNode } from 'react'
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

      <div className="mx-auto w-full max-w-4xl">
        <RoundTimeline cycle={cycle} showPhase />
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
