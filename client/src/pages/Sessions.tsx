import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  deleteSession,
  isSessionStage,
  setSessionSignup,
  setSessionsOpen,
  updateSession,
} from '../api/sessions'
import { ActionMessage } from '../components/ActionMessage'
import { SlotPicker } from '../components/interviews/SlotPicker'
import { SessionForm } from '../components/sessions/SessionForm'
import { SessionRow } from '../components/sessions/SessionRow'
import { Button, Card, EmptyState, SectionHeading, Spinner } from '../components/ui'
import { useCycle } from '../context/CycleContext'
import { byInterviewDay, interviewDay, interviewTimeRange } from '../lib/interviews'
import { pageTitle } from '../lib/pageTitles'
import { groupsQuery, makeupQuery, sessionScheduleQuery } from '../lib/queries'

/** When this round's coffee chats or showcases run: set them, open sign-up, and place anyone who needs it. */
export default function Sessions() {
  const { cycle } = useCycle()
  const queryClient = useQueryClient()
  const stage = isSessionStage(cycle?.current_stage) ? cycle.current_stage : null
  const query = sessionScheduleQuery(cycle?.id, stage)
  const { data, error: loadError, refetch } = useQuery({
    ...query,
    enabled: !!cycle && stage !== null,
    // Applicants are picking while this is open.
    refetchOnWindowFocus: true,
  })
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null)

  if (!cycle || !stage) {
    return (
      <Card>
        <EmptyState title="Sessions" hint="Set up session times here during Coffee Chat and Showcase & Final Round." />
      </Card>
    )
  }
  if (!data) {
    return (
      <Card>
        {loadError ? (
          <div className="flex flex-col items-center gap-3 py-8 text-sm text-slate-600">
            <p>Could not load the sessions.</p>
            <Button variant="secondary" size="sm" onClick={() => void refetch()}>
              Retry
            </Button>
          </div>
        ) : (
          <Spinner label="Loading sessions" />
        )}
      </Card>
    )
  }

  // Moving someone between sessions takes them out of their old one's group.
  const reload = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: query.queryKey }),
      queryClient.invalidateQueries({ queryKey: groupsQuery(cycle.id, stage).queryKey }),
      queryClient.invalidateQueries({ queryKey: makeupQuery(cycle.id, stage).queryKey }),
    ])

  async function run(action: () => Promise<void>, done: string): Promise<boolean> {
    // The last message stays until this one replaces it, so the list doesn't
    // jump under someone's thumb.
    setBusy(true)
    try {
      await action()
      setMessage({ text: done, failed: false })
      return true
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : 'That did not work.', failed: true })
      return false
    } finally {
      // After a failure too: it usually means someone else picked first.
      await reload()
      setBusy(false)
    }
  }

  const { sessions, unsigned } = data
  const free = sessions.filter((s) => s.applicants.length < s.capacity && Date.parse(s.starts_at) > Date.now())
  const spots = free.reduce((n, s) => n + s.capacity - s.applicants.length, 0)
  const signedUp = sessions.reduce((n, s) => n + s.applicants.length, 0)
  const kinds = [
    { label: stage === 'coffee_chat' ? 'Coffee chat' : 'Showcase', isMakeup: false, open: data.open },
    ...(stage === 'coffee_chat' ? [{ label: 'Make-up', isMakeup: true, open: data.makeups_open }] : []),
  ]

  const place = (person: { application_id: string; full_name: string }, sessionId: string | null) => {
    const session = sessions.find((s) => s.id === sessionId)
    return run(
      () => setSessionSignup(person.application_id, sessionId),
      session
        ? `${person.full_name} is down for ${interviewDay(session.starts_at)}, ${interviewTimeRange(session.starts_at, session.minutes)}. The system doesn't email them.`
        : `Took ${person.full_name} out of their session. The system doesn't email them.`,
    )
  }

  return (
    <div className="space-y-6">
      <SectionHeading
        title={pageTitle('/sessions', stage)!}
        subtitle={`${signedUp} signed up · ${unsigned.length} still to pick · ${spots} spot${spots === 1 ? '' : 's'} free`}
      />

      <Card className="px-5 py-4">
        <h2 className="text-sm font-semibold text-slate-900">Applicant sign-up</h2>
        <p className="mt-0.5 text-xs text-slate-500">
          While it’s open, applicants pick one session on their status page and can change it until 24 hours before.
        </p>
        <ul className="mt-2 divide-y divide-slate-100">
          {kinds.map((kind) => (
            <li key={kind.label} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
              <span className="text-sm text-slate-800">
                {kind.label}{' '}
                <span className={`text-xs font-semibold ${kind.open ? 'text-success-fg' : 'text-slate-500'}`}>
                  {kind.open ? 'Open' : 'Closed'}
                </span>
              </span>
              <Button
                variant={kind.open ? 'secondary' : 'primary'}
                size="sm"
                disabled={busy || (!kind.open && !sessions.some((s) => s.is_makeup === kind.isMakeup))}
                aria-label={`${kind.open ? 'Close' : 'Open'} ${kind.label} sign-up`}
                onClick={() =>
                  run(
                    () => setSessionsOpen({ cycle_id: cycle.id, stage, is_makeup: kind.isMakeup, open: !kind.open }),
                    kind.open
                      ? `${kind.label} sign-up is closed. Everyone keeps their spot.`
                      : `${kind.label} sign-up is open. Let applicants know; the system doesn't email them.`,
                  )
                }
              >
                {kind.open ? 'Close sign-up' : 'Open sign-up'}
              </Button>
            </li>
          ))}
        </ul>
      </Card>

      {message && <ActionMessage {...message} />}

      <SessionForm
        key={stage}
        cycleId={cycle.id}
        stage={stage}
        onAdded={async (text) => {
          setMessage({ text, failed: false })
          await reload()
        }}
      />

      {sessions.length === 0 ? (
        <Card>
          <EmptyState title="No sessions yet" hint="Add the first one above, then open sign-up." />
        </Card>
      ) : (
        byInterviewDay(sessions).map(([day, daySessions]) => (
          <Card key={day} className="px-5 py-4">
            <h2 className="text-sm font-semibold text-slate-900">{day}</h2>
            <ul className="mt-2 divide-y divide-slate-100">
              {daySessions.map((session) => (
                <SessionRow
                  key={session.id}
                  session={session}
                  others={free.filter((s) => s.id !== session.id)}
                  disabled={busy}
                  onSave={(input) => run(() => updateSession(session.id, input), 'Saved.')}
                  onDelete={() => void run(() => deleteSession(session.id), 'Deleted the session.')}
                  onMove={(person, id) => void place(person, id)}
                />
              ))}
            </ul>
          </Card>
        ))
      )}

      {sessions.length > 0 && unsigned.length > 0 && (
        <Card className="px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">Still to pick ({unsigned.length})</h2>
          <ul className="mt-2 divide-y divide-slate-100">
            {unsigned.map((person) => (
              <li key={person.application_id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0 text-sm text-slate-800">
                  {person.full_name}
                  <span className="block truncate text-xs text-slate-500">{person.email}</span>
                </span>
                <SlotPicker
                  label={`Place ${person.full_name}`}
                  prompt="Place in…"
                  slots={free}
                  disabled={busy}
                  onPick={(id) => void place(person, id)}
                />
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  )
}
