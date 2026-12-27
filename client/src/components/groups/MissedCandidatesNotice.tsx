import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { MAKEUP_STAGES, missedCandidates } from '../../lib/makeups'
import { isSessionStage } from '../../api/sessions'
import { attendanceQuery, groupableQuery, makeupQuery, sessionScheduleQuery } from '../../lib/queries'
import type { Stage } from '../../types'

/**
 * Who never checked in, shown before a round moves to deliberation: groups lock
 * then, so it is the last chance for a make-up (#175). It informs and never
 * blocks. Nobody is rejected for missing a chat; an admin decides.
 */
export function MissedCandidatesNotice({ cycleId, stage }: { cycleId: string; stage: Stage }) {
  const enabled = MAKEUP_STAGES.includes(stage)
  // Read again each time it opens: a cached list could miss check-ins made at the
  // door from another device.
  const fresh = { enabled, staleTime: 0 }
  const eligible = useQuery({ ...groupableQuery(cycleId, stage), ...fresh })
  const attendance = useQuery({ ...attendanceQuery(cycleId, stage), ...fresh })
  const makeups = useQuery({ ...makeupQuery(cycleId, stage), ...fresh })
  // A round in sessions sets its make-ups up there too.
  const sessionStage = isSessionStage(stage) ? stage : null
  const { data: schedule } = useQuery({
    ...sessionScheduleQuery(cycleId, sessionStage),
    enabled: enabled && sessionStage !== null,
  })
  if (!enabled) return null

  if (eligible.isError || attendance.isError || makeups.isError) {
    return (
      <p className="mt-2 text-xs text-danger-fg">
        Couldn&rsquo;t check who missed this round. Look at the Groups screen before moving on.
      </p>
    )
  }
  const missed = missedCandidates(eligible.data, attendance.data, makeups.data)
  if (!missed) return <p className="mt-2 text-xs text-slate-500">Checking who missed this round…</p>

  const { waiting, unresolved } = missed
  const total = waiting.length + unresolved.length
  if (total === 0) return null

  const names = (list: { full_name: string }[]) => list.map((a) => a.full_name).join(', ')
  return (
    <div className="mt-2 rounded-lg border border-warning/30 bg-warning-bg/60 px-3 py-2 text-xs text-slate-700">
      <p className="font-semibold">
        {total} candidate{total === 1 ? '' : 's'} never checked in
      </p>
      <div className="max-h-40 overflow-y-auto">
        {waiting.length > 0 && <p className="mt-1">In a make-up group: {names(waiting)}</p>}
        {unresolved.length > 0 && <p className="mt-1">No make-up planned: {names(unresolved)}</p>}
      </div>
      <p className="mt-1">
        Groups lock in deliberation.{' '}
        <Link to={schedule?.sessions.length ? '/sessions' : '/groups'} className="font-medium text-bruin-700 underline">
          Set up make-ups
        </Link>{' '}
        first, or move on and decide on them there.
      </p>
    </div>
  )
}
