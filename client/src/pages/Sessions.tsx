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
import { SignupToggle } from '../components/interviews/SignupToggle'
import { UnplacedPeople } from '../components/interviews/UnplacedPeople'
import { SessionForm } from '../components/sessions/SessionForm'
import { SessionRow } from '../components/sessions/SessionRow'
import { Button, Card, EmptyState, LoadError, SectionHeading, Spinner } from '../components/ui'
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
  // Null until pressed: the form starts open when there is nothing else here.
  const [formOpen, setFormOpen] = useState<boolean | null>(null)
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
          <LoadError title="Couldn't load the sessions" onRetry={() => void refetch()} />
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
      // After a failure too: it usually means something changed meanwhile.
      await reload()
      setBusy(false)
    }
  }

  const { sessions, unsigned } = data
  const upcoming = sessions.filter((s) => Date.parse(s.starts_at) > Date.now())
  const signedUp = sessions.reduce((n, s) => n + s.applicants.filter((a) => a.gone !== 'withdrawn').length, 0)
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

  const days = byInterviewDay(sessions)
  const adding = formOpen ?? sessions.length === 0

  return (
    <div className="space-y-6">
      <SectionHeading
        title={pageTitle('/sessions', stage)!}
        subtitle={`${signedUp} signed up, ${unsigned.length} still to pick`}
        action={
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            {kinds.map((kind) => (
              <SignupToggle
                key={kind.label}
                kind={kind.label}
                open={kind.open}
                showKind={kinds.length > 1}
                disabled={busy || (!kind.open && !sessions.some((s) => s.is_makeup === kind.isMakeup))}
                onToggle={() =>
                  void run(
                    () => setSessionsOpen({ cycle_id: cycle.id, stage, is_makeup: kind.isMakeup, open: !kind.open }),
                    kind.open
                      ? `${kind.label} sign-up is closed. Everyone signed up keeps their session.`
                      : `${kind.label} sign-up is open. Let applicants know; the system doesn't email them.`,
                  )
                }
              />
            ))}
            <Button aria-expanded={adding} onClick={() => setFormOpen(!adding)}>
              {adding ? 'Done adding' : 'Add a session'}
            </Button>
          </div>
        }
      />

      {message && <ActionMessage {...message} />}

      {adding && (
        <SessionForm
          key={stage}
          cycleId={cycle.id}
          stage={stage}
          onAdded={async (text) => {
            // Stays open: sessions are usually added a few at a time.
            setFormOpen(true)
            setMessage({ text, failed: false })
            await reload()
          }}
        />
      )}

      {sessions.length === 0 ? (
        <Card>
          <EmptyState title="No sessions yet" hint="Add the first one above, then open sign-up." />
        </Card>
      ) : (
        <div className={`grid grid-cols-1 items-start gap-6 ${unsigned.length > 0 ? 'xl:grid-cols-[minmax(0,1fr)_400px]' : ''}`}>
          <div className="space-y-6">
            {days.map(([day, daySessions]) => (
              <Card key={day} className="px-7 py-6">
                <h2 className="text-base font-semibold text-slate-900">{day}</h2>
                <ul className="mt-1.5 divide-y divide-slate-100">
                  {daySessions.map((session) => (
                    <SessionRow
                      key={session.id}
                      session={session}
                      others={upcoming.filter((s) => s.id !== session.id)}
                      disabled={busy}
                      onSave={(input) => run(() => updateSession(session.id, input), 'Saved.')}
                      onDelete={() => void run(() => deleteSession(session.id), 'Deleted the session.')}
                      onMove={(person, id) => void place(person, id)}
                    />
                  ))}
                </ul>
              </Card>
            ))}
          </div>
          {unsigned.length > 0 && (
            <UnplacedPeople
              title="Still to pick"
              verb="Place"
              prompt="Place in…"
              people={unsigned}
              slots={upcoming}
              disabled={busy}
              onPick={(person, id) => void place(person, id)}
            />
          )}
        </div>
      )}

      <p className="text-sm text-slate-600">
        While sign-up is open, applicants pick one session on their status page and can change it until 24 hours before. Los
        Angeles time.
      </p>
    </div>
  )
}
