import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  deleteInterviewSlot,
  setInterviewBooking,
  setInterviewer,
  setInterviewerLimits,
  setInterviewsOpen,
  type InterviewSlot,
} from '../api/interviews'
import { InterviewerEditor } from '../components/interviews/InterviewerEditor'
import { InterviewerLimits } from '../components/interviews/InterviewerLimits'
import { InterviewSlotForm } from '../components/interviews/InterviewSlotForm'
import { Button, Card, EmptyState, SectionHeading, Spinner } from '../components/ui'
import { useCycle } from '../context/CycleContext'
import { byInterviewDay, interviewDay, interviewTimeRange } from '../lib/interviews'
import { bookedInterviewsQuery, interviewScheduleQuery, teamQuery } from '../lib/queries'

/** Final Round interview times: set them, open sign-up, and book for anyone who needs it. */
export default function Interviews() {
  const { cycle } = useCycle()
  const queryClient = useQueryClient()
  const active = cycle?.current_stage === 'group_showcase'
  const query = interviewScheduleQuery(cycle?.id)
  const { data, error: loadError, refetch } = useQuery({
    ...query,
    enabled: active,
    // Applicants are booking while this is open.
    refetchOnWindowFocus: true,
  })
  const { data: team } = useQuery({ ...teamQuery(cycle?.id, 'final_round'), enabled: active })
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null)

  if (!cycle || !active) {
    return (
      <Card>
        <EmptyState title="Interviews" hint="Set up interview times here once the cycle reaches Showcase & Final Round." />
      </Card>
    )
  }
  if (!data) {
    return (
      <Card>
        {loadError ? (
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

  // Round Grading and member home read the same interviews under their own key.
  const reload = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: query.queryKey }),
      queryClient.invalidateQueries({ queryKey: bookedInterviewsQuery(cycle?.id).queryKey }),
    ])

  async function refresh(text: string) {
    setMessage({ text, failed: false })
    await reload()
  }

  async function run(action: () => Promise<void>, done: string) {
    setBusy(true)
    setMessage(null)
    try {
      await action()
      setMessage({ text: done, failed: false })
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : 'That did not work.', failed: true })
    } finally {
      // After a failure too: it usually means someone else booked first.
      await reload()
      setBusy(false)
    }
  }

  const { open, slots, unbooked, min, max } = data
  const staff = (team ?? [])
    .filter((m) => m.user.is_active !== false)
    .map((m) => ({ user_id: m.user.id, full_name: m.user.full_name }))
  const short = slots
    .filter((s) => Date.parse(s.starts_at) > Date.now())
    .flatMap((s) => s.applicants)
    .filter((a) => a.interviewers.length < min).length
  const free = slots.filter((s) => s.applicants.length < s.capacity && Date.parse(s.starts_at) > Date.now())
  const places = free.reduce((n, s) => n + s.capacity - s.applicants.length, 0)
  const bookedCount = slots.reduce((n, s) => n + s.applicants.length, 0)

  const book = (person: { application_id: string; full_name: string }, slotId: string | null) => {
    const slot = slots.find((s) => s.id === slotId)
    return run(
      () => setInterviewBooking(person.application_id, slotId),
      slot
        ? `Booked ${person.full_name} for ${interviewDay(slot.starts_at)}, ${interviewTimeRange(slot.starts_at, slot.minutes)}. The system doesn't email them.`
        : `Cancelled ${person.full_name}'s interview. The system doesn't email them.`,
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <SectionHeading
          title="Interviews"
          subtitle={`${bookedCount} booked · ${unbooked.length} still to book · ${places} place${places === 1 ? '' : 's'} free · ${short} need${short === 1 ? 's' : ''} interviewers`}
        />
        <Button
          variant={open ? 'secondary' : 'primary'}
          disabled={busy || (!open && slots.length === 0)}
          onClick={() =>
            run(
              () => setInterviewsOpen(cycle.id, !open),
              open
                ? 'Sign-up is closed. Bookings are kept.'
                : "Sign-up is open. Let applicants know; the system doesn't email them.",
            )
          }
        >
          {open ? 'Close sign-up' : 'Open sign-up'}
        </Button>
      </div>

      <p className="text-sm text-slate-600">
        {open
          ? 'Applicants can book on their status page, and change it until 24 hours before.'
          : 'Applicants can’t see the free times or change a booking until you open sign-up.'}
      </p>

      {message && (
        <p
          role={message.failed ? 'alert' : 'status'}
          className={`rounded-xl border px-5 py-3 text-sm ${message.failed ? 'border-danger/30 bg-danger-bg text-danger-fg' : 'border-slate-200 bg-white text-slate-700'}`}
        >
          {message.text}
        </p>
      )}

      <InterviewSlotForm cycleId={cycle.id} onAdded={refresh} />

      <InterviewerLimits
        key={`${min}-${max}`}
        min={min}
        max={max}
        disabled={busy}
        onSave={(fewest, most) => run(() => setInterviewerLimits(cycle.id, fewest, most), 'Saved.')}
      />

      {unbooked.length > 0 && (
        <Card className="px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">Still to book ({unbooked.length})</h2>
          <ul className="mt-2 divide-y divide-slate-100">
            {unbooked.map((person) => (
              <li key={person.application_id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="text-sm text-slate-800">{person.full_name}</span>
                <SlotPicker label={`Book ${person.full_name}`} prompt="Book for…" slots={free} disabled={busy} onPick={(id) => book(person, id)} />
              </li>
            ))}
          </ul>
        </Card>
      )}

      {slots.length === 0 ? (
        <Card>
          <EmptyState title="No times yet" hint="Add the first ones above, then open sign-up." />
        </Card>
      ) : (
        byInterviewDay(slots).map(([day, daySlots]) => (
          <Card key={day} className="px-5 py-4">
            <h2 className="text-sm font-semibold text-slate-900">{day}</h2>
            <ul className="mt-2 divide-y divide-slate-100">
              {daySlots.map((slot) => (
                <li key={slot.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3">
                  <div>
                    <p className="text-sm font-medium text-slate-800 tabular">{interviewTimeRange(slot.starts_at, slot.minutes)}</p>
                    <p className="text-xs text-slate-500">
                      {[slot.location, `${slot.applicants.length} of ${slot.capacity} booked`].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  {slot.applicants.length === 0 ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      onClick={() => run(() => deleteInterviewSlot(slot.id), 'Deleted the time.')}
                    >
                      Delete
                    </Button>
                  ) : (
                    <ul className="space-y-4">
                      {slot.applicants.map((person) => (
                        <li key={person.application_id} className="space-y-2">
                          <div className="flex flex-wrap items-center justify-end gap-2">
                            <span className="text-sm text-slate-800">{person.full_name}</span>
                            <SlotPicker
                              label={`Move ${person.full_name}`}
                              prompt="Move to…"
                              slots={free.filter((s) => s.id !== slot.id)}
                              disabled={busy}
                              onPick={(id) => book(person, id)}
                            />
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={busy}
                              aria-label={`Cancel ${person.full_name}'s interview`}
                              onClick={() => {
                                if (window.confirm(`Cancel ${person.full_name}'s interview? Its interviewers are taken off too.`)) void book(person, null)
                              }}
                            >
                              Cancel
                            </Button>
                          </div>
                          <InterviewerEditor
                            person={person}
                            min={min}
                            max={max}
                            staff={staff}
                            disabled={busy}
                            onChange={(who, on) =>
                              run(
                                () =>
                                  setInterviewer({
                                    application_id: person.application_id,
                                    slot_id: slot.id,
                                    user_id: who.user_id,
                                    on,
                                  }),
                                on
                                  ? `${who.full_name} is interviewing ${person.full_name}. The system doesn't email them.`
                                  : `Took ${who.full_name} off ${person.full_name}'s interview.`,
                              )
                            }
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        ))
      )}
    </div>
  )
}

/** Picking a time acts at once, so it goes back to its prompt afterwards. */
function SlotPicker({
  label,
  prompt,
  slots,
  disabled,
  onPick,
}: {
  label: string
  prompt: string
  slots: InterviewSlot[]
  disabled: boolean
  onPick: (slotId: string) => void
}) {
  return (
    <select
      aria-label={label}
      value=""
      disabled={disabled || slots.length === 0}
      onChange={(e) => onPick(e.target.value)}
      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-bruin-800 focus:ring-1 focus:ring-bruin-800 disabled:text-slate-400"
    >
      <option value="" disabled>
        {slots.length === 0 ? 'No free times' : prompt}
      </option>
      {byInterviewDay(slots).map(([day, daySlots]) => (
        <optgroup key={day} label={day}>
          {daySlots.map((s) => (
            <option key={s.id} value={s.id}>
              {[interviewTimeRange(s.starts_at, s.minutes), s.location].filter(Boolean).join(' · ')}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  )
}
