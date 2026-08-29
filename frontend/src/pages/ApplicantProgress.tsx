import { Link } from 'react-router-dom'
import { useAuthedSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import { getMyApplication, getTimeline, listSlots } from '../api/applications'
import type { Application, InterviewSlot, TimelineEvent } from '../types'
import { STAGE_LABELS } from '../types'
import { useAsync } from '../components/useAsync'
import {
  Card,
  EmptyState,
  SectionHeading,
  Spinner,
  StatusBadge,
  formatDate,
  formatDateTime,
} from '../components/ui'
import { CheckIcon } from '../components/icons'

/**
 * Applicant-facing progress view: where they stand in the funnel and what is
 * coming up next. The application answers themselves live on the "My
 * application" screen, so they are deliberately not repeated here.
 *
 * Strict Privacy Guarantee: Zero exposure of reviewer identities, committee notes,
 * rubric scores, or internal deliberations.
 */
export default function ApplicantProgress() {
  const { user } = useAuthedSession()
  const { cycle, loading: cycleLoading } = useCycle()

  const { data: app, loading: appLoading } = useAsync<Application | null>(
    () => getMyApplication(user.id, cycle?.id),
    [user.id, cycle?.id],
  )
  const { data: slots } = useAsync(() => (app ? listSlots(app.id) : Promise.resolve([])), [app?.id])

  if (appLoading || cycleLoading) {
    return (
      <Card>
        <Spinner label="Loading your progress" />
      </Card>
    )
  }

  if (!app) {
    return (
      <Card className="flex flex-col items-center gap-4 py-4">
        <EmptyState
          title="No application on file"
          hint="Submit your application to start tracking your progress here."
        />
        <Link
          to="/apply"
          className="rounded-xl bg-bruin-800 px-5 py-2.5 text-xs font-semibold text-white shadow-sm hover:bg-bruin-900 transition"
        >
          Start your application
        </Link>
      </Card>
    )
  }

  return (
    <div className="space-y-6">
      <SectionHeading
        title={`Hi ${app.full_name.split(' ')[0]} — here's where you stand`}
        subtitle={cycle?.name}
      />

      <Card className="overflow-hidden">
        <div className="border-b border-slate-200 bg-linear-to-r from-bruin-800 to-bruin-600 px-6 py-5 text-white">
          <div className="text-xs font-medium uppercase tracking-wide text-bruin-100">
            Current stage
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-3">
            <span className="text-2xl font-semibold">{STAGE_LABELS[app.stage]}</span>
            <StatusBadge status={app.status} />
          </div>
          {cycle?.decisions_release_at && (
            <p className="mt-2 text-sm text-bruin-100">
              Final decisions release {formatDate(cycle.decisions_release_at)}.
            </p>
          )}
        </div>

        <Timeline applicationId={app.id} cycleId={cycle?.id} />
      </Card>

      <UpcomingCard slots={slots ?? []} />
    </div>
  )
}

function Timeline({ applicationId, cycleId }: { applicationId: string; cycleId?: string }) {
  const { data: events, loading } = useAsync<TimelineEvent[]>(
    () => getTimeline(applicationId, cycleId),
    [applicationId, cycleId],
  )

  if (loading || !events) return <Spinner label="Loading timeline" />

  return (
    <ol className="px-6 py-6">
      {events.map((event, i) => {
        const last = i === events.length - 1
        return (
          <li key={event.stage} className="relative flex gap-4 pb-6">
            {!last && (
              <span
                className={`absolute left-2.75 top-6 h-full w-0.5 ${
                  event.state === 'complete' ? 'bg-bruin-500' : 'bg-slate-200'
                }`}
                aria-hidden
              />
            )}

            <span
              className={`relative z-10 mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                event.state === 'complete'
                  ? 'bg-bruin-500 text-white'
                  : event.state === 'current'
                    ? 'bg-gold-500 text-bruin-900 ring-4 ring-gold-100'
                    : 'border-2 border-slate-200 bg-white text-slate-400'
              }`}
              aria-hidden
            >
              {event.state === 'complete' ? <CheckIcon className="h-4 w-4" /> : i + 1}
            </span>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-3">
                <span
                  className={`text-sm font-semibold ${
                    event.state === 'upcoming' ? 'text-slate-400' : 'text-slate-900'
                  }`}
                >
                  {STAGE_LABELS[event.stage]}
                </span>
                {event.state === 'current' && (
                  <span className="rounded-full bg-gold-100 px-2 py-0.5 text-[11px] font-medium text-gold-700">
                    You are here
                  </span>
                )}
                {event.occurred_at && (
                  <span className="text-xs text-slate-500">
                    {formatDateTime(event.occurred_at)}
                  </span>
                )}
              </div>
              {event.detail && <p className="mt-0.5 text-sm text-slate-500">{event.detail}</p>}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

/** Surfaces the next scheduled commitment, which is the thing applicants actually check for. */
function UpcomingCard({ slots }: { slots: InterviewSlot[] }) {
  const next = (slots ?? [])
    .filter((s) => new Date(s.scheduled_at) > new Date())
    .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))[0]

  if (!next) return null

  return (
    <Card className="border-gold-300 bg-gold-100/40">
      <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wide text-gold-700">Up next</div>
          <div className="mt-1 text-sm font-semibold text-slate-900">
            {STAGE_LABELS[next.stage]} · {formatDateTime(next.scheduled_at)}
          </div>
          <div className="text-sm text-slate-600">
            {next.location}
            {next.interviewer_names && next.interviewer_names.length > 0
              ? ` · with ${next.interviewer_names.join(', ')}`
              : ''}
          </div>
        </div>
        <button className="rounded-lg border border-gold-700/30 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
          Add to calendar
        </button>
      </div>
    </Card>
  )
}
