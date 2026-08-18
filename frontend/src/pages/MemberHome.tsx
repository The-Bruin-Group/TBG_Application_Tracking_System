import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { getCycle, listGradingQueue, listReviewsByReviewer } from '../mock/api'
import { ROUND_CONFIG, categoryIdsFor } from '../mock/data'
import { useAuthedSession } from '../context/SessionContext'
import type { Application, Cycle, Review } from '../types'
import { STAGE_LABELS, isComplete } from '../types'
import { useAsync } from '../components/useAsync'
import RoundTimeline from '../components/RoundTimeline'
import { Card, Spinner } from '../components/ui'

/**
 * Club member landing: where the club is, and what that means for them right
 * now. The grading card is scoped to the current round — the same filter the
 * grading screen applies — so the count here matches what they'll see there.
 */
export default function MemberHome() {
  const { user } = useAuthedSession()
  const { data: cycle, loading } = useAsync<Cycle>(getCycle, [])
  const { data: apps } = useAsync<Application[]>(
    () => listGradingQueue(user.id, 'member'),
    [user.id],
  )
  const { data: reviews } = useAsync<Review[]>(
    () => listReviewsByReviewer(user.id),
    [user.id],
  )

  const stats = useMemo(() => {
    if (!cycle) return null
    const stage = cycle.current_stage
    const ids = categoryIdsFor(stage)
    const gradeable = ROUND_CONFIG[stage].surface !== 'none'

    const reviewByAppId = new Map(
      (reviews ?? []).filter((r) => r.stage === stage).map((r) => [r.application_id, r]),
    )
    const mine = (apps ?? []).filter((a) => a.stage === stage)
    let done = 0
    for (const app of mine) {
      const review = reviewByAppId.get(app.id)
      if (review && review.submitted_at && isComplete(review, ids)) done += 1
    }

    return { gradeable, assigned: mine.length, done, remaining: mine.length - done }
  }, [cycle, apps, reviews])

  if (loading || !cycle) {
    return (
      <Card>
        <Spinner label="Loading" />
      </Card>
    )
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">
          Welcome back, {user.full_name.split(' ')[0]}
        </h1>
        <p className="mt-0.5 text-sm text-slate-500">
          Here's where {cycle.name} stands and what's on your plate.
        </p>
      </div>

      <section>
        <SectionLabel>Round timeline</SectionLabel>
        <RoundTimeline cycle={cycle} />
      </section>

      <section>
        <SectionLabel>Your grading</SectionLabel>
        <Card className="px-6 py-5">
          {!stats?.gradeable ? (
            <div>
              <p className="text-sm font-medium text-slate-900">
                No grading in {STAGE_LABELS[cycle.current_stage]}
              </p>
              <p className="mt-0.5 text-sm text-slate-500">
                This round is deliberation. Sit tight — the next grading round will show up
                here.
              </p>
            </div>
          ) : stats.assigned === 0 ? (
            <div>
              <p className="text-sm font-medium text-slate-900">
                Nothing assigned to you yet
              </p>
              <p className="mt-0.5 text-sm text-slate-500">
                Applicants for {STAGE_LABELS[cycle.current_stage]} show up here once an admin
                assigns them to you.
              </p>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-6">
                <BigStat value={stats.remaining} label="left to grade" />
                <BigStat value={stats.done} label="submitted" muted />
                <BigStat value={stats.assigned} label="assigned" muted />
              </div>
              <Link
                to="/grade"
                className="rounded-lg bg-bruin-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-bruin-700"
              >
                {stats.remaining > 0
                  ? `Grade ${STAGE_LABELS[cycle.current_stage].toLowerCase()} →`
                  : 'Review your submissions →'}
              </Link>
            </div>
          )}
        </Card>
      </section>
    </div>
  )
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
}: {
  value: number
  label: string
  muted?: boolean
}) {
  return (
    <div>
      <div
        className={`text-3xl font-semibold ${muted ? 'text-slate-400' : 'text-slate-900'}`}
      >
        {value}
      </div>
      <div className="text-xs text-slate-500">{label}</div>
    </div>
  )
}
