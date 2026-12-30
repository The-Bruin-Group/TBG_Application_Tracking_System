import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  deleteInterviewSlot,
  setInterviewBooking,
  setInterviewer,
  setInterviewsOpen,
} from '../api/interviews'
import { ActionMessage } from '../components/ActionMessage'
import { InterviewerEditor } from '../components/interviews/InterviewerEditor'
import { InterviewSlotForm } from '../components/interviews/InterviewSlotForm'
import { GoneTag } from '../components/GoneTag'
import { Button, Card, EmptyState, SectionHeading, Spinner } from '../components/ui'
import { SlotPicker } from '../components/interviews/SlotPicker'
import { useCycle } from '../context/CycleContext'
import { byInterviewDay, interviewDay, interviewTimeRange } from '../lib/interviews'
import { pageTitle } from '../lib/pageTitles'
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

  // Grading and member home read the same interviews under their own key.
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
    // The last message stays until this one replaces it, so the list doesn't
    // jump under someone's thumb.
    setBusy(true)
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

  const { open, slots, unbooked } = data
  const staff = (team ?? [])
    .filter((m) => m.user.is_active !== false)
    .map((m) => ({ user_id: m.user.id, full_name: m.user.full_name }))
  // Someone who withdrew once it had started is only there as a record.
  const booked = slots.flatMap((s) => s.applicants).filter((a) => a.gone !== 'withdrawn')
  // Started ones count too: one running with nobody on it needs someone now.
  const unstaffed = booked.filter((a) => a.interviewers.length === 0).length
  const free = slots.filter((s) => s.applicants.length < s.capacity && Date.parse(s.starts_at) > Date.now())
  const places = free.reduce((n, s) => n + s.capacity - s.applicants.length, 0)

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
          title={pageTitle('/interviews')!}
          subtitle={`${booked.length} booked · ${unbooked.length} still to book · ${places} place${places === 1 ? '' : 's'} free · ${unstaffed} without an interviewer`}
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

      {message && <ActionMessage {...message} />}

      <InterviewSlotForm cycleId={cycle.id} onAdded={refresh} />

      {unbooked.length > 0 && (
        <Card className="px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">Still to book ({unbooked.length})</h2>
          <ul className="mt-2 divide-y divide-slate-100">
            {unbooked.map((person) => (
              <li key={person.application_id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0 text-sm text-slate-800">
                  {person.full_name}
                  <span className="block truncate text-xs text-slate-500">{person.email}</span>
                </span>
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
                  <div className="min-w-0 wrap-anywhere">
                    <p className="text-sm font-medium text-slate-800 tabular">{interviewTimeRange(slot.starts_at, slot.minutes)}</p>
                    <p className="text-xs text-slate-500">
                      {[slot.location, `${slot.applicants.filter((a) => a.gone !== 'withdrawn').length} of ${slot.capacity} booked`].filter(Boolean).join(' · ')}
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
                    <ul className="w-full min-w-0 space-y-4 sm:w-auto">
                      {slot.applicants.map((person) => (
                        <li key={person.application_id} className="space-y-2">
                          <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                            <span className="w-full text-sm font-medium text-slate-800 sm:w-auto sm:font-normal">
                              {person.full_name}
                              {person.gone && <GoneTag gone={person.gone} />}
                            </span>
                            {person.gone !== 'withdrawn' && (
                              <>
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
                              </>
                            )}
                          </div>
                          {person.gone !== 'withdrawn' && (
                            <InterviewerEditor
                              person={person}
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
                          )}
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
