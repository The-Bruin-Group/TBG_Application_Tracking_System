import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { setMyInterview, type InterviewTime } from '../../api/interviews'
import { CHANGE_NOTICE_MS, byInterviewDay, interviewDay, interviewTimeRange } from '../../lib/interviews'
import { myInterviewQuery } from '../../lib/queries'
import { Button, Card, Spinner } from '../ui'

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

  if (!data) {
    return (
      <Card className="px-6 py-5">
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

  async function save(slotId: string | null) {
    setSaving(true)
    setError(null)
    try {
      await setMyInterview(cycleId, slotId)
      setChanging(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save. Try again.')
    } finally {
      setChosen(null)
      // After a failure too: it usually means someone else took the time.
      await queryClient.invalidateQueries({ queryKey: query.queryKey })
      setSaving(false)
    }
  }

  return (
    <Card className="space-y-4 px-6 py-5">
      <div>
        <h3 className="text-sm font-semibold text-slate-900">Final Round interview</h3>
        {booking ? (
          <>
            <p className="mt-1.5 text-sm text-slate-800">
              {describe(booking)}
              {booking.location && ` · ${booking.location}`}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {canChange
                ? 'Los Angeles time. You can change this until 24 hours before.'
                : 'Los Angeles time. Contact us if you need to change this.'}
            </p>
          </>
        ) : (
          <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
            {!open
              ? 'Interview sign-up is not open yet. You’ll pick a time here.'
              : slots.length === 0
                ? 'No times are free right now. Check back, or contact us.'
                : 'Pick a time. All times are Los Angeles time.'}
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
      {picking &&
        byInterviewDay(slots).map(([day, daySlots]) => (
          <fieldset key={day} disabled={saving}>
            <legend className="text-xs font-semibold text-slate-700">{day}</legend>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {daySlots.map((slot) => (
                <label
                  key={slot.id}
                  className={`flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-sm ${
                    chosen === slot.id ? 'border-bruin-800 bg-bruin-50' : 'border-slate-300 bg-white hover:bg-slate-50'
                  }`}
                >
                  <input type="radio" name="interview-time" checked={chosen === slot.id} onChange={() => setChosen(slot.id)} />
                  <span>
                    {interviewTimeRange(slot.starts_at, slot.minutes)}
                    {slot.location && <span className="block text-xs text-slate-500">{slot.location}</span>}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        ))}

      {picking && pick && Date.parse(pick.starts_at) - Date.now() <= CHANGE_NOTICE_MS && (
        <p className="text-xs text-warning-fg">This is less than 24 hours away, so you won’t be able to change it here.</p>
      )}

      {(picking && slots.length > 0) || canChange ? (
        <div className="flex flex-wrap items-center gap-2">
          {picking ? (
            <>
              <Button onClick={() => save(chosen)} disabled={saving || !pick}>
                {saving ? 'Saving…' : booking ? 'Move my interview' : 'Book this time'}
              </Button>
              {booking && (
                <Button variant="secondary" onClick={() => setChanging(false)} disabled={saving}>
                  Keep my time
                </Button>
              )}
            </>
          ) : (
            <>
              <Button variant="secondary" size="sm" onClick={() => setChanging(true)} disabled={saving}>
                Change time
              </Button>
              <Button
                variant="secondary"
                size="sm"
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
