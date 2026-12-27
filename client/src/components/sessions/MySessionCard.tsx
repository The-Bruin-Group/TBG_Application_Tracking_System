import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { setMySession } from '../../api/sessions'
import { CHANGE_NOTICE_MS, interviewDay, interviewTimeRange } from '../../lib/interviews'
import { mySessionQuery } from '../../lib/queries'
import { TimeChoices } from '../interviews/TimeChoices'
import { Button, Card } from '../ui'

/** An applicant's coffee chat or showcase: the session they picked, and the ones they could. */
export function MySessionCard({ cycleId, userId }: { cycleId: string; userId: string }) {
  const queryClient = useQueryClient()
  const query = mySessionQuery(cycleId, userId)
  // Others are picking too, so coming back to the tab checks what is left.
  const { data, isError, refetch } = useQuery({ ...query, refetchOnWindowFocus: true })
  const [changing, setChanging] = useState(false)
  const [chosen, setChosen] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (isError && !data) {
    return (
      <Card className="px-6 py-5">
        <p className="text-sm text-slate-600">
          Could not load your session.{' '}
          <button type="button" onClick={() => void refetch()} className="font-semibold underline underline-offset-2">
            Retry
          </button>
        </p>
      </Card>
    )
  }
  // Not every round uses sessions, so nothing is promised while loading.
  if (!data) return null

  const { stage, open, signup, checked_in, missed, can_change, sessions } = data
  const picking = !checked_in && (!signup || missed || (changing && can_change))
  const pick = sessions.find((s) => s.id === chosen)
  const name = stage === 'coffee_chat' ? 'Coffee chat' : 'Group Showcase'
  const kinds = [
    { label: name, sessions: sessions.filter((s) => !s.is_makeup) },
    { label: 'Make-up coffee chat', sessions: sessions.filter((s) => s.is_makeup) },
  ].filter((k) => k.sessions.length > 0)

  const title = signup?.is_makeup ? 'Make-up coffee chat' : !signup && kinds.length > 1 ? 'Choose your coffee chat' : name

  function startChanging() {
    setChanging(true)
    // The list may be from when the page opened, and places free up.
    void refetch()
  }

  async function save(sessionId: string | null) {
    setSaving(true)
    setError(null)
    try {
      await setMySession(cycleId, sessionId)
      setChanging(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save. Try again.')
    } finally {
      setChosen(null)
      // After a failure too: it usually means the session filled up.
      await queryClient.invalidateQueries({ queryKey: query.queryKey })
      setSaving(false)
    }
  }

  return (
    <Card className="space-y-4 px-6 py-5">
      <div>
        <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
        {signup && (
          <p className="mt-1.5 text-sm text-slate-800">
            {interviewDay(signup.starts_at)}, {interviewTimeRange(signup.starts_at, signup.minutes)}
            {signup.location && ` · ${signup.location}`}
          </p>
        )}
        <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
          {checked_in
            ? 'You’re checked in.'
            : missed
              ? sessions.length > 0
                ? 'You weren’t checked in for this session. You can pick a make-up below.'
                : 'You weren’t checked in for this session. Contact us if you missed it.'
              : signup
                ? can_change
                  ? 'Los Angeles time. You can change this until 24 hours before.'
                  : 'Los Angeles time. Contact us if you need to change this.'
                : !open
                  ? 'Sign-up is not open yet. You’ll pick a time here.'
                  : sessions.length === 0
                    ? 'No sessions have room right now. Check back, or contact us.'
                    : 'Pick one time. All times are Los Angeles time.'}
        </p>
      </div>

      {error && (
        <p role="alert" className="text-sm font-medium text-danger-fg">
          {error}
        </p>
      )}

      {changing && can_change && sessions.length === 0 && (
        <p className="text-sm text-slate-600">No other sessions have room right now.</p>
      )}
      {picking &&
        kinds.map((kind) => (
          <section key={kind.label} aria-label={kind.label} className="space-y-3">
            {/* One kind needs no heading of its own: the card already names it. */}
            {(kinds.length > 1 || kind.label !== name) && (
              <h4 className="border-t border-slate-100 pt-3 text-sm font-semibold text-slate-900">{kind.label}</h4>
            )}
            <TimeChoices name="session" slots={kind.sessions} chosen={chosen} onChoose={setChosen} disabled={saving} />
          </section>
        ))}

      {picking && pick && Date.parse(pick.starts_at) - Date.now() <= CHANGE_NOTICE_MS && (
        <p className="text-xs text-warning-fg">This is less than 24 hours away, so you won’t be able to change it here.</p>
      )}

      {picking && sessions.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => save(chosen)} disabled={saving || !pick}>
            {saving ? 'Saving…' : signup && !missed ? 'Change my time' : 'Sign up'}
          </Button>
          {signup && !missed && (
            <Button variant="secondary" onClick={() => setChanging(false)} disabled={saving}>
              Keep my time
            </Button>
          )}
        </div>
      ) : can_change ? (
        <div className="flex flex-wrap items-center gap-2">
          {!changing && (
            <Button variant="secondary" size="sm" onClick={startChanging} disabled={saving}>
              Change time
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            disabled={saving}
            onClick={() => {
              if (window.confirm('Give up your spot? Someone else may take it.')) void save(null)
            }}
          >
            Give up my spot
          </Button>
        </div>
      ) : null}
    </Card>
  )
}
