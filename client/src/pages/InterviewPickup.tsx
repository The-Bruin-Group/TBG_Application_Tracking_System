import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { setInterviewer, type BookedInterview } from '../api/interviews'
import { Button, Card, EmptyState, LoadError, SectionHeading, Spinner } from '../components/ui'
import { useCycle } from '../context/CycleContext'
import { useAuthedSession } from '../context/SessionContext'
import { byInterviewDay, interviewTimeRange, interviewsOverlap } from '../lib/interviews'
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
          <LoadError title="Couldn't load the interviews" onRetry={() => void refetch()} />
        ) : (
          <Spinner label="Loading interviews" />
        )}
      </Card>
    )
  }

  const isMine = (i: BookedInterview) => i.interviewers.some((p) => p.user_id === user.id)
  const mine = data.interviews.filter(isMine)
  // Your own stay after they end, as a record of who you saw.
  const shown = data.interviews.filter((i) => isMine(i) || Date.parse(i.starts_at) > Date.now())
  const unstaffed = shown.filter((i) => i.interviewers.length === 0).length

  async function change(interview: BookedInterview, on: boolean) {
    setBusy(true)
    setError(null)
    try {
      await setInterviewer({ application_id: interview.application_id, slot_id: interview.slot_id, on })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save. Try again.')
    } finally {
      // After a failure too: it usually means the interview moved.
      await queryClient.invalidateQueries({ queryKey: query.queryKey })
      setBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      <SectionHeading
        title={pageTitle('/interviews')!}
        subtitle={`You’re on ${mine.length}. ${unstaffed === 0 ? 'Every interview has someone.' : `${unstaffed} still ${unstaffed === 1 ? 'needs' : 'need'} someone.`} All times are Los Angeles time.`}
      />
      {error && (
        <p role="alert" className="rounded-xl bg-danger-bg px-5 py-3 text-sm text-danger-fg">
          {error}
        </p>
      )}

      {shown.length === 0 ? (
        <Card>
          <EmptyState title="Nothing to pick up yet" hint="Interviews appear here as applicants book them." />
        </Card>
      ) : (
        byInterviewDay(shown).map(([day, interviews]) => (
          <Card key={day} className="px-7 py-6">
            <h2 className="text-base font-semibold text-slate-900">{day}</h2>
            <ul className="mt-1.5 divide-y divide-slate-100 text-sm">
              {interviews.map((i) => {
                const on = isMine(i)
                const started = Date.parse(i.starts_at) <= Date.now()
                const clash = !on && mine.some((m) => interviewsOverlap(m, i))
                return (
                  <li key={i.application_id} className="flex flex-wrap items-center gap-x-6 gap-y-1.5 py-3.5">
                    <span className="w-36 shrink-0 text-slate-700 tabular">{interviewTimeRange(i.starts_at, i.minutes)}</span>
                    <div className="min-w-40 flex-1">
                      <p className="font-semibold text-slate-900">{i.full_name}</p>
                      {i.location && <p className="wrap-anywhere text-slate-600">{i.location}</p>}
                    </div>
                    <span className={`min-w-32 ${i.interviewers.length === 0 ? 'font-medium text-warning-fg' : 'text-slate-700'}`}>
                      {i.interviewers.map((p) => (p.user_id === user.id ? 'You' : p.full_name)).join(', ') || 'Needs someone'}
                    </span>
                    <span className="flex w-28 justify-end max-sm:ml-auto">
                      {started ? null : on ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          aria-label={`Drop ${i.full_name}'s interview`}
                          onClick={() => void change(i, false)}
                        >
                          Drop
                        </Button>
                      ) : clash ? (
                        <span className="text-slate-600">Overlaps yours</span>
                      ) : (
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={busy}
                          aria-label={`Pick up ${i.full_name}'s interview`}
                          onClick={() => void change(i, true)}
                        >
                          Pick up
                        </Button>
                      )}
                    </span>
                  </li>
                )
              })}
            </ul>
          </Card>
        ))
      )}

      <p className="text-sm text-slate-600">
        Pick up the interviews you can make. If an applicant changes their time, you’re taken off that interview, so check back.
      </p>
    </div>
  )
}
