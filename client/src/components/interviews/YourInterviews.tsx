import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { interviewDay, interviewTimeRange } from '../../lib/interviews'
import { bookedInterviewsQuery } from '../../lib/queries'
import { Card } from '../ui'

/** Member home: the interviews you have picked up that are not over yet. */
export function YourInterviews({ cycleId, userId }: { cycleId: string; userId: string }) {
  const { data, isError } = useQuery(bookedInterviewsQuery(cycleId))
  if (!data && !isError) return null

  const mine = (data?.interviews ?? []).filter(
    (i) =>
      i.interviewers.some((p) => p.user_id === userId) &&
      Date.parse(i.starts_at) + i.minutes * 60_000 > Date.now(),
  )
  return (
    <Card className="p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-slate-900">Your interviews</h2>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-semibold text-bruin-800">
          <Link to="/grade?part=interviews" className="underline underline-offset-2">
            Grade interviews
          </Link>
          <Link to="/interviews" className="underline underline-offset-2">
            Pick up interviews
          </Link>
        </div>
      </div>
      {isError ? (
        <p className="mt-2 text-sm text-slate-600">Could not load your interviews.</p>
      ) : mine.length === 0 ? (
        <p className="mt-2 text-sm text-slate-600">You have none coming up.</p>
      ) : (
        <ul className="mt-2 divide-y divide-slate-100">
          {mine.map((i) => (
            <li key={i.application_id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5">
              <span className="text-sm font-medium text-slate-800">{i.full_name}</span>
              <span className="text-xs text-slate-500 tabular">
                {[`${interviewDay(i.starts_at)}, ${interviewTimeRange(i.starts_at, i.minutes)}`, i.location]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}
