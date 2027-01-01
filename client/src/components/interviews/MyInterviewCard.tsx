import { useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { setMyInterview, type InterviewTime } from '../../api/interviews'
import { CHANGE_NOTICE_MS, interviewDay, interviewTimeRange } from '../../lib/interviews'
import { myInterviewQuery } from '../../lib/queries'
import { Button, Card, Spinner } from '../ui'
import { TimeChoices } from './TimeChoices'

const describe = (time: InterviewTime) =>
  `${interviewDay(time.starts_at)}, ${interviewTimeRange(time.starts_at, time.minutes)}`

/** An applicant's Final Round interview: what they have booked, and the free times. */
export function MyInterviewCard({ cycleId, userId }: { cycleId: string; userId: string }) {
  const queryClient = useQueryClient()
  const query = myInterviewQuery(cycleId, userId)
  // Others are booking too, so coming back to the tab checks what is left.
  const { data, isError, refetch } = useQuery({ ...query, refetchOnWindowFocus: true })
  const [changing, setChanging] = useState(false)
  const [chosen, setChosen] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** What just happened, for a screen reader. */
  const [said, setSaid] = useState('')
  // The buttons pressed here go away, so the focus moves to the heading.
  const heading = useRef<HTMLHeadingElement>(null)

  if (!data) {
    return (
      <Card className="border-0! p-6 shadow-none! sm:p-7">
        {isError ? (
          <p className="text-sm text-slate-600">
            Could not load your interview.{' '}
            <button type="button" onClick={() => void refetch()} className="font-semibold underline underline-offset-2">
              Retry
            </button>
          </p>
        ) : (
          <Spinner label="Loading your interview" />
        )}
      </Card>
    )
  }

  const { open, booking, slots } = data
  const canChange = open && !!booking && Date.parse(booking.starts_at) - Date.now() > CHANGE_NOTICE_MS
  const picking = open && (!booking || (changing && canChange))
  const pick = slots.find((s) => s.id === chosen)

  function startChanging() {
    setChanging(true)
    setChosen(null)
    heading.current?.focus()
    // The list may be from when the page opened, and places free up.
    void refetch()
  }

  async function save(slotId: string | null) {
    setSaving(true)
    setError(null)
    setSaid('')
    let done = ''
    try {
      await setMyInterview(cycleId, slotId)
      setChanging(false)
      setChosen(null)
      done = !slotId ? 'Your interview is cancelled.' : booking ? 'Your interview is moved.' : 'Your interview is booked.'
    } catch (err) {
      // Keep what they picked, so trying again is one press. If it has gone, so has the button.
      setError(err instanceof Error ? err.message : 'Could not save. Try again.')
    } finally {
      // After a failure too: it can mean someone else took the time.
      await queryClient.invalidateQueries({ queryKey: query.queryKey })
      setSaving(false)
      setSaid(done)
      heading.current?.focus()
    }
  }

  return (
    <Card className="space-y-4 border-0! p-6 shadow-none! sm:p-7">
      <div>
        <h3 ref={heading} tabIndex={-1} className="w-fit rounded text-base font-semibold text-slate-900 outline-none focus-visible:ring-2 focus-visible:ring-bruin-500 focus-visible:ring-offset-2">
          Final Round interview
        </h3>
        <p role="status" className="sr-only">
          {said}
        </p>
        {booking ? (
          <>
            <p className="mt-1.5 text-sm wrap-anywhere text-slate-800">
              {describe(booking)}
              {booking.location && ` · ${booking.location}`}
            </p>
            <p className="mt-1 text-sm text-slate-600">
              {canChange
                ? 'Los Angeles time. You can change this until 24 hours before.'
                : 'Los Angeles time. Contact us if you need to change this.'}
            </p>
          </>
        ) : (
          <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
            {!open
              ? 'Interview sign-up isn’t open right now. When it is, you’ll pick a time here.'
              : slots.length === 0
                ? 'No times are free right now. Check back, or contact us.'
                : 'Pick a time. All times are Los Angeles time.'}{' '}
            This is separate from your Group Showcase.
          </p>
        )}
      </div>

      {error && (
        <p role="alert" className="text-sm font-medium text-danger-fg">
          {error}
        </p>
      )}

      {picking && booking && slots.length === 0 && (
        <p className="text-sm text-slate-600">No other times are free right now.</p>
      )}
      {picking && <TimeChoices name="interview-time" slots={slots} chosen={chosen} onChoose={setChosen} disabled={saving} />}

      {picking && pick && Date.parse(pick.starts_at) - Date.now() <= CHANGE_NOTICE_MS && (
        <p className="text-sm text-warning-fg">This is less than 24 hours away, so you won’t be able to change it here.</p>
      )}

      {(picking && slots.length > 0) || canChange ? (
        <div className="flex flex-wrap items-center gap-2">
          {picking ? (
            <>
              <Button onClick={() => save(chosen)} disabled={saving || !pick}>
                {saving ? 'Saving…' : booking ? 'Move my interview' : 'Book this time'}
              </Button>
              {booking && (
                <Button variant="secondary" onClick={() => {
                  setChanging(false)
                  heading.current?.focus()
                }} disabled={saving}>
                  Keep my time
                </Button>
              )}
            </>
          ) : (
            <>
              <Button variant="secondary" onClick={startChanging} disabled={saving}>
                Change time
              </Button>
              <Button
                variant="secondary"
               
                disabled={saving}
                onClick={() => {
                  if (window.confirm('Cancel your interview? Someone else may take this time.')) void save(null)
                }}
              >
                Cancel interview
              </Button>
            </>
          )}
        </div>
      ) : null}
    </Card>
  )
}
