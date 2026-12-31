import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  deleteInterviewSlot,
  setInterviewBooking,
  setInterviewer,
  setInterviewsOpen,
  type InterviewSlot,
  type Interviewer,
} from '../api/interviews'
import { ActionMessage } from '../components/ActionMessage'
import { InterviewerEditor } from '../components/interviews/InterviewerEditor'
import { InterviewSlotForm } from '../components/interviews/InterviewSlotForm'
import { GoneTag } from '../components/GoneTag'
import { Button, Card, EmptyState, LoadError, SectionHeading, Spinner } from '../components/ui'
import { SignupToggle } from '../components/interviews/SignupToggle'
import { SlotPicker } from '../components/interviews/SlotPicker'
import { UnplacedPeople } from '../components/interviews/UnplacedPeople'
import { useCycle } from '../context/CycleContext'
import { byInterviewDay, interviewDay, interviewTimeRange } from '../lib/interviews'
import { pageTitle } from '../lib/pageTitles'
import { bookedInterviewsQuery, interviewScheduleQuery, teamQuery } from '../lib/queries'

/** Someone who withdrew is still listed at their time, but no longer takes a place. */
const takenIn = (slot: { applicants: { gone: string | null }[] }) => slot.applicants.filter((a) => a.gone !== 'withdrawn').length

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
  // Null until pressed: the form starts open when there is nothing else here.
  const [formOpen, setFormOpen] = useState<boolean | null>(null)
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
          <LoadError title="Couldn't load the interviews" onRetry={() => void refetch()} />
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

  const adding = formOpen ?? slots.length === 0

  return (
    <div className="space-y-6">
      <SectionHeading
        title={pageTitle('/interviews')!}
        subtitle={[
          `${booked.length} booked`,
          `${unbooked.length} still to book`,
          `${places} place${places === 1 ? '' : 's'} free`,
          `${unstaffed} without an interviewer`,
        ].join(', ')}
        action={
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <SignupToggle
              kind="Interview"
              open={open}
              disabled={busy || (!open && slots.length === 0)}
              onToggle={() =>
                void run(
                  () => setInterviewsOpen(cycle.id, !open),
                  open
                    ? 'Sign-up is closed. Bookings are kept.'
                    : "Sign-up is open. Let applicants know; the system doesn't email them.",
                )
              }
            />
            <Button aria-expanded={adding} onClick={() => setFormOpen(!adding)}>
              {adding ? 'Done adding' : 'Add interview times'}
            </Button>
          </div>
        }
      />

      {message && <ActionMessage {...message} />}

      {adding && (
        <InterviewSlotForm
          cycleId={cycle.id}
          onAdded={(text) => {
            // Stays open: times are usually added a day at a time.
            setFormOpen(true)
            return refresh(text)
          }}
        />
      )}

      {slots.length === 0 && (
        <Card>
          <EmptyState title="No times yet" hint="Add the first ones above, then open sign-up." />
        </Card>
      )}
      {(slots.length > 0 || unbooked.length > 0) && (
        <div className={`grid grid-cols-1 items-start gap-6 ${slots.length > 0 && unbooked.length > 0 ? 'xl:grid-cols-[minmax(0,1fr)_400px]' : ''}`}>
          {slots.length > 0 && (
            <div className="space-y-6">
              {byInterviewDay(slots).map(([day, daySlots]) => (
                <Card key={day} className="px-7 py-6">
                  <h2 className="text-base font-semibold text-slate-900">{day}</h2>
                  <ul className="mt-1.5 divide-y divide-slate-100 text-sm">
                    {daySlots.map((slot) => (
                      <li key={slot.id} className="flex flex-wrap items-start gap-x-6 gap-y-3 py-4">
                        <div className="w-36 shrink-0 wrap-anywhere">
                          <p className="font-semibold text-slate-900 tabular">{interviewTimeRange(slot.starts_at, slot.minutes)}</p>
                          <p className="text-slate-600">{slot.location}</p>
                        </div>
                        <div className="min-w-60 flex-1 space-y-4">
                          {slot.applicants.map((person) => (
                            <BookedPerson
                              key={person.application_id}
                              person={person}
                              staff={staff}
                              slots={free.filter((s) => s.id !== slot.id)}
                              disabled={busy}
                              onMove={(id) => void book(person, id)}
                              onInterviewer={(who, on) =>
                                void run(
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
                          ))}
                          {takenIn(slot) < slot.capacity && (
                            <div className="flex items-center justify-between gap-3 text-slate-600">
                              {slot.applicants.length === 0 && slot.capacity === 1
                                ? 'Free'
                                : `${takenIn(slot)} of ${slot.capacity} booked`}
                              {slot.applicants.length === 0 && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="-mr-3"
                                  disabled={busy}
                                  aria-label={`Delete ${interviewTimeRange(slot.starts_at, slot.minutes)}`}
                                  onClick={() => run(() => deleteInterviewSlot(slot.id), 'Deleted the time.')}
                                >
                                  Delete
                                </Button>
                              )}
                            </div>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </Card>
              ))}
            </div>
          )}
          {unbooked.length > 0 && (
            <UnplacedPeople
              title="Still to book"
              verb="Book"
              prompt="Book for…"
              people={unbooked}
              slots={free}
              disabled={busy}
              onPick={(person, id) => void book(person, id)}
            />
          )}
        </div>
      )}

      <p className="text-sm text-slate-600">
        {open
          ? 'Applicants can book on their status page, and change it until 24 hours before. Los Angeles time.'
          : 'Applicants can’t see the free times or change a booking until you open sign-up.'}
      </p>
    </div>
  )
}

/** One applicant's interview: who is on it, and the changes to it once you press Edit. */
function BookedPerson({
  person,
  staff,
  slots,
  disabled,
  onMove,
  onInterviewer,
}: {
  person: InterviewSlot['applicants'][number]
  staff: Interviewer[]
  /** Free times they could move to. */
  slots: InterviewSlot[]
  disabled: boolean
  /** Null cancels it. */
  onMove: (slotId: string | null) => void
  onInterviewer: (who: Interviewer, on: boolean) => void
}) {
  const [editing, setEditing] = useState(false)
  const gone = person.gone === 'withdrawn'
  const names = person.interviewers.map((i) => i.full_name).join(', ')
  return (
    <div>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-semibold text-slate-900">
            {person.full_name}
            {person.gone && <GoneTag gone={person.gone} />}
          </p>
          {!gone && !editing && (
            <p className={names ? 'text-slate-600' : 'font-medium text-warning-fg'}>{names || 'Needs someone'}</p>
          )}
        </div>
        {!gone && (
          <Button
            variant="ghost"
            size="sm"
            className="-mr-3"
            aria-expanded={editing}
            aria-label={`${editing ? 'Done editing' : 'Edit'} ${person.full_name}'s interview`}
            onClick={() => setEditing(!editing)}
          >
            {editing ? 'Done' : 'Edit'}
          </Button>
        )}
      </div>
      {editing && !gone && (
        <div className="mt-2 space-y-3">
          <InterviewerEditor person={person} staff={staff} disabled={disabled} onChange={onInterviewer} />
          <div className="flex flex-wrap items-center gap-2">
            <SlotPicker label={`Move ${person.full_name}`} prompt="Move to…" slots={slots} disabled={disabled} onPick={onMove} />
            <Button
              variant="dangerOutline"
              size="sm"
              disabled={disabled}
              aria-label={`Cancel ${person.full_name}'s interview`}
              onClick={() => {
                if (window.confirm(`Cancel ${person.full_name}'s interview? Its interviewers are taken off too.`)) onMove(null)
              }}
            >
              Cancel interview
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
