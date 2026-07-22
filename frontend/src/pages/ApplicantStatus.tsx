import { getCycle, getMyApplication, getTimeline, listSlots } from '../mock/api'
import { useSession } from '../context/SessionContext'
import type { Application, TimelineEvent } from '../types'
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

export default function ApplicantStatus() {
  const { user } = useSession()

  const { data: app, loading } = useAsync<Application | null>(
    () => getMyApplication(user.id),
    [user.id],
  )
  const { data: cycle } = useAsync(getCycle, [])

  if (loading) {
    return (
      <Card>
        <Spinner label="Loading your application" />
      </Card>
    )
  }

  if (!app) {
    return (
      <Card>
        <EmptyState
          title="No application on file"
          hint="Applications for the current cycle open in September."
        />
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
        <div className="border-b border-slate-200 bg-gradient-to-r from-bruin-800 to-bruin-600 px-6 py-5 text-white">
          <div className="text-xs font-medium uppercase tracking-wide text-bruin-100">
            Current stage
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-3">
            <span className="text-2xl font-semibold">{STAGE_LABELS[app.stage]}</span>
            <StatusBadge status={app.status} />
          </div>
          {cycle && (
            <p className="mt-2 text-sm text-bruin-100">
              Final decisions release {formatDate(cycle.decisions_release_at)}.
            </p>
          )}
        </div>

        <Timeline applicationId={app.id} />
      </Card>

      <UpcomingCard applicationId={app.id} />

      <Card>
        <div className="border-b border-slate-200 px-6 py-4">
          <h3 className="text-sm font-semibold text-slate-900">Your submitted application</h3>
          <p className="mt-0.5 text-sm text-slate-500">
            Submitted {formatDateTime(app.submitted_at)} · read-only after the deadline
          </p>
        </div>
        <dl className="divide-y divide-slate-100">
          <div className="grid gap-1 px-6 py-4 sm:grid-cols-3">
            <dt className="text-sm font-medium text-slate-700">Major</dt>
            <dd className="text-sm text-slate-600 sm:col-span-2">{app.major}</dd>
          </div>
          <div className="grid gap-1 px-6 py-4 sm:grid-cols-3">
            <dt className="text-sm font-medium text-slate-700">Graduation year</dt>
            <dd className="text-sm text-slate-600 sm:col-span-2">{app.grad_year}</dd>
          </div>
          {app.responses.map((response) => (
            <div key={response.prompt_id} className="grid gap-1 px-6 py-4 sm:grid-cols-3">
              <dt className="text-sm font-medium text-slate-700">{response.prompt}</dt>
              <dd className="text-sm leading-relaxed text-slate-600 sm:col-span-2">
                {response.answer}
              </dd>
            </div>
          ))}
        </dl>
      </Card>
    </div>
  )
}

function Timeline({ applicationId }: { applicationId: string }) {
  const { data: events, loading } = useAsync<TimelineEvent[]>(
    () => getTimeline(applicationId),
    [applicationId],
  )

  if (loading || !events) return <Spinner label="Loading timeline" />

  return (
    <ol className="px-6 py-6">
      {events.map((event, i) => {
        const last = i === events.length - 1
        return (
          <li key={event.stage} className="relative flex gap-4 pb-6 last:pb-0">
            {!last && (
              <span
                className={`absolute left-[11px] top-6 h-full w-0.5 ${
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
              {event.state === 'complete' ? '✓' : i + 1}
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
              {event.detail && (
                <p className="mt-0.5 text-sm text-slate-500">{event.detail}</p>
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

/** Surfaces the next scheduled commitment, which is the thing applicants actually check for. */
function UpcomingCard({ applicationId }: { applicationId: string }) {
  const { data: slots } = useAsync(() => listSlots(applicationId), [applicationId])

  const next = (slots ?? [])
    .filter((s) => new Date(s.scheduled_at) > new Date())
    .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))[0]

  if (!next) return null

  return (
    <Card className="border-gold-300 bg-gold-100/40">
      <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wide text-gold-700">
            Up next
          </div>
          <div className="mt-1 text-sm font-semibold text-slate-900">
            {STAGE_LABELS[next.stage]} · {formatDateTime(next.scheduled_at)}
          </div>
          <div className="text-sm text-slate-600">
            {next.location} · with {next.interviewer_names.join(', ')}
          </div>
        </div>
        <button className="rounded-lg border border-gold-700/30 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
          Add to calendar
        </button>
      </div>
    </Card>
  )
}
