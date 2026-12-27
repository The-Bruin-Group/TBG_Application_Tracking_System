import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { setInterviewer, type BookedInterview } from '../api/interviews'
import { Button, Card, EmptyState, SectionHeading, Spinner } from '../components/ui'
import { useCycle } from '../context/CycleContext'
import { useAuthedSession } from '../context/SessionContext'
import { byInterviewDay, interviewTimeRange, interviewerNeed, interviewsOverlap } from '../lib/interviews'
import { pageTitle } from '../lib/pageTitles'
import { bookedInterviewsQuery } from '../lib/queries'

/** Members put themselves on the interviews applicants have booked. */
export default function InterviewPickup() {
  const { user } = useAuthedSession()
  const { cycle } = useCycle()
  const queryClient = useQueryClient()
  const active = cycle?.current_stage === 'group_showcase'
  const query = bookedInterviewsQuery(cycle?.id)
  const { data, isError, refetch } = useQuery({
    ...query,
    enabled: active,
    // Others are picking up while this is open.
    refetchOnWindowFocus: true,
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!cycle || !active) {
    return (
      <Card>
        <EmptyState title="Interviews" hint="You can pick up interviews here during Showcase & Final Round." />
      </Card>
    )
  }
  if (!data) {
    return (
      <Card>
        {isError ? (
          <div className="flex flex-col items-center gap-3 py-8 text-sm text-slate-600">
            <p>Could not load the interviews.</p>
            <Button variant="secondary" size="sm" onClick={() => void refetch()}>
              Retry
            </Button>
          </div>
        ) : (
          <Spinner label="Loading interviews" />
        )}
      </Card>
    )
  }

  const { min, max } = data
  const isMine = (i: BookedInterview) => i.interviewers.some((p) => p.user_id === user.id)
  const mine = data.interviews.filter(isMine)
  // Your own stay after they end, as a record of who you saw.
  const shown = data.interviews.filter((i) => isMine(i) || Date.parse(i.starts_at) > Date.now())
  const needed = shown.filter((i) => Date.parse(i.starts_at) > Date.now() && i.interviewers.length < min).length

  async function change(interview: BookedInterview, on: boolean) {
    setBusy(true)
    setError(null)
    try {
      await setInterviewer({ application_id: interview.application_id, slot_id: interview.slot_id, on })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save. Try again.')
    } finally {
      // After a failure too: it usually means the interview filled up or moved.
      await queryClient.invalidateQueries({ queryKey: query.queryKey })
      setBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      <SectionHeading
        title={pageTitle('/interviews')!}
        subtitle={`You're on ${mine.length} · ${needed} still need${needed === 1 ? 's' : ''} interviewers`}
      />
      <p className="text-sm text-slate-600">
        Pick up the interviews you can make. If the applicant changes the time, you’re taken off, so check back. All times
        are Los Angeles time.
      </p>
      {error && (
        <p role="alert" className="rounded-xl border border-danger/30 bg-danger-bg px-5 py-3 text-sm text-danger-fg">
          {error}
        </p>
      )}

      {shown.length === 0 ? (
        <Card>
          <EmptyState title="Nothing to pick up yet" hint="Interviews appear here as applicants book them." />
        </Card>
      ) : (
        byInterviewDay(shown).map(([day, interviews]) => (
          <Card key={day} className="px-5 py-4">
            <h2 className="text-sm font-semibold text-slate-900">{day}</h2>
            <ul className="mt-2 divide-y divide-slate-100">
              {interviews.map((i) => {
                const on = isMine(i)
                const started = Date.parse(i.starts_at) <= Date.now()
                const need = interviewerNeed(i.interviewers.length, min, max)
                const clash = !on && mine.some((m) => interviewsOverlap(m, i))
                return (
                  <li key={i.application_id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-800">
                        <span className="tabular">{interviewTimeRange(i.starts_at, i.minutes)}</span> · {i.full_name}
                      </p>
                      <p className="text-xs text-slate-500">
                        {[
                          i.location,
                          i.interviewers.length > 0
                            ? i.interviewers.map((p) => (p.user_id === user.id ? 'You' : p.full_name)).join(', ')
                            : 'Nobody yet',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      {!started && (
                        <span className={`text-xs font-medium ${need.short ? 'text-warning-fg' : 'text-slate-500'}`}>
                          {need.text}
                        </span>
                      )}
                      {started ? null : on ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={busy}
                          aria-label={`Drop ${i.full_name}'s interview`}
                          onClick={() => void change(i, false)}
                        >
                          Drop
                        </Button>
                      ) : clash ? (
                        <span className="text-xs text-slate-500">Overlaps yours</span>
                      ) : i.interviewers.length < max ? (
                        <Button
                          size="sm"
                          disabled={busy}
                          aria-label={`Pick up ${i.full_name}'s interview`}
                          onClick={() => void change(i, true)}
                        >
                          Pick up
                        </Button>
                      ) : null}
                    </div>
                  </li>
                )
              })}
            </ul>
          </Card>
        ))
      )}
    </div>
  )
}
