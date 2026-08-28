import { useCycle } from '../context/CycleContext'
import { useSession } from '../context/SessionContext'
import { STAGE_LABELS } from '../types'
import { Card, StageBadge } from '../components/ui'
import { ClipboardIcon } from '../components/icons'

/**
 * Round-day check-in.
 *
 * Placeholder for now — the attendance data model, API, and roster live in a
 * follow-up. This ships the route and nav entry so the Round Specific group is
 * complete and the screen has a home to grow into.
 */
export default function CheckIn() {
  const { role } = useSession()
  const { cycle } = useCycle()

  if (role !== 'admin') {
    return (
      <Card className="p-8 text-center">
        <p className="font-display text-lg font-semibold text-slate-800">Access Restricted</p>
        <p className="mt-2 text-sm text-slate-500">
          Check-in is restricted to club administrators.
        </p>
      </Card>
    )
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="font-display text-2xl font-bold tracking-tight text-bruin-900">
              Check-In
            </h1>
            {cycle && <StageBadge stage={cycle.current_stage} />}
          </div>
          <p className="mt-1 text-sm text-slate-500">
            Mark applicants present as they arrive for {cycle ? STAGE_LABELS[cycle.current_stage] : 'the round'}.
          </p>
        </div>
      </div>

      <Card className="p-12 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-400">
          <ClipboardIcon className="h-6 w-6" />
        </div>
        <p className="mt-4 font-display text-base font-semibold text-slate-800">
          Attendance tracking is coming soon
        </p>
        <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">
          This is where admins will run day-of check-in for the active round — pull up the
          roster, mark who showed up, and see live attendance counts. The roster and controls
          land in an upcoming update.
        </p>
      </Card>
    </div>
  )
}
