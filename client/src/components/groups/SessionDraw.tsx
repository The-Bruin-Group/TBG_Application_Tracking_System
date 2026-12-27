import { useState } from 'react'
import { drawSessionGroups, type PnmGroup, type PnmGroupMember } from '../../api/groups'
import type { RoundSession } from '../../api/sessions'
import { confirmingNotes } from '../../lib/confirmingNotes'
import { planGroups } from '../../lib/groupPlan'
import { interviewDay, interviewTimeRange } from '../../lib/interviews'
import { GROUP_POOL_LABELS } from '../../types'
import { Button, Card, NumberField } from '../ui'

/** Draw a round's groups one session at a time (admin). */
export function SessionDraw({
  sessions,
  groups,
  groupable,
  checkedInAppIds,
  canDraw,
  onDrawn,
}: {
  sessions: RoundSession[]
  groups: PnmGroup[]
  /** Everyone active in the round, for their pools. */
  groupable: PnmGroupMember[]
  /** Null until loaded, when nothing can be redrawn yet. */
  checkedInAppIds: Set<string> | null
  /** Setup and grading: a later session is drawn after an earlier one has met. */
  canDraw: boolean
  onDrawn: (message: string) => Promise<void>
}) {
  const people = new Map(groupable.map((p) => [p.application_id, p]))
  return (
    <Card className="px-5 py-4">
      <h2 className="text-sm font-semibold text-slate-900">Draw groups by session</h2>
      <p className="mt-0.5 text-xs text-slate-500">
        Freshman and Sophomore+ stay apart, unless a session has only one or two of either. Once a session is drawn,
        applicants can’t join or leave it themselves.
      </p>
      <ul className="mt-2 divide-y divide-slate-100">
        {sessions.map((session) => (
          <SessionDrawRow
            key={session.id}
            session={session}
            groups={groups.filter((g) => g.session_id === session.id)}
            people={session.applicants.flatMap((a) => people.get(a.application_id) ?? [])}
            checkedInAppIds={checkedInAppIds}
            canDraw={canDraw}
            onDrawn={onDrawn}
          />
        ))}
      </ul>
    </Card>
  )
}

function SessionDrawRow({
  session,
  groups,
  people,
  checkedInAppIds,
  canDraw,
  onDrawn,
}: {
  session: RoundSession
  groups: PnmGroup[]
  people: PnmGroupMember[]
  checkedInAppIds: Set<string> | null
  canDraw: boolean
  onDrawn: (message: string) => Promise<void>
}) {
  const [wanted, setWanted] = useState<number | null>(null)
  const [redrawing, setRedrawing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const seated = new Set(groups.flatMap((g) => g.members.map((m) => m.application_id)))
  // Someone checked in between groups is waiting to be placed, and someone who
  // was cleared as a no-show isn't: neither is for a draw to seat.
  const waiting = people.filter((p) => !seated.has(p.application_id))
  const drawn = groups.length > 0
  const met = Date.parse(session.starts_at) <= Date.now()
  const canRedraw = drawn && checkedInAppIds !== null && ![...seated].some((id) => checkedInAppIds.has(id))
  const choosing = !drawn || redrawing || (waiting.length > 0 && !met)
  const plan = planGroups(redrawing || !drawn ? people : waiting, wanted)
  const when = `${interviewDay(session.starts_at)}, ${interviewTimeRange(session.starts_at, session.minutes)}`

  async function draw() {
    setBusy(true)
    setError(null)
    try {
      let result = { groups_created: 0, applicants_assigned: 0 }
      const done = await confirmingNotes(async (delete_notes) => {
        result = await drawSessionGroups({ session_id: session.id, groups: plan?.groups, redraw: redrawing, delete_notes })
      })
      if (!done) return
      setRedrawing(false)
      setWanted(null)
      await onDrawn(
        `Drew ${result.groups_created} group${result.groups_created === 1 ? '' : 's'} for ${result.applicants_assigned} applicant${result.applicants_assigned === 1 ? '' : 's'} on ${when}.`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not draw the groups.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div>
          <p className="text-sm font-medium text-slate-800">
            {when}
            {session.is_makeup && (
              <span className="ml-2 rounded-full bg-gold-100 px-2 py-0.5 text-[11px] font-semibold text-gold-700">Make-up</span>
            )}
          </p>
          <p className="text-xs text-slate-500">
            {[
              session.location,
              `${people.length} signed up`,
              drawn && `${groups.length} group${groups.length === 1 ? '' : 's'}`,
              drawn && waiting.length > 0 && `${waiting.length} not in a group`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        {canDraw && people.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {choosing && plan && (
              <>
                <label className="flex items-center gap-2 text-xs font-medium text-slate-600">
                  Groups
                  <NumberField
                    min={plan.min}
                    max={plan.max}
                    value={plan.groups}
                    onChange={setWanted}
                    disabled={busy}
                    className="w-16 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 outline-none transition focus:border-bruin-800 focus:ring-1 focus:ring-bruin-800"
                  />
                </label>
                <Button size="sm" variant={redrawing ? 'danger' : 'primary'} onClick={draw} disabled={busy} aria-label={`Draw groups for ${when}`}>
                  {busy ? 'Drawing…' : redrawing ? 'Confirm redraw' : drawn ? `Group the other ${waiting.length}` : 'Draw groups'}
                </Button>
              </>
            )}
            {drawn && (redrawing || canRedraw) && (
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                aria-label={redrawing ? undefined : `Redraw groups for ${when}`}
                onClick={() => {
                  setRedrawing(!redrawing)
                  setWanted(null)
                  setError(null)
                }}
              >
                {redrawing ? 'Cancel' : 'Redraw'}
              </Button>
            )}
          </div>
        )}
      </div>
      {canDraw && choosing && plan && (
        <p className="mt-1.5 text-xs text-slate-500">
          {redrawing && 'This deletes the session’s groups, hosts and grading assignments and starts over. It would make '}
          {plan.pools
            .map(
              (p) =>
                `${p.groups} ${GROUP_POOL_LABELS[p.pool]} group${p.groups === 1 ? '' : 's'} of ${p.smallest === p.largest ? p.largest : `${p.smallest}–${p.largest}`}`,
            )
            .join(', ')}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-1.5 text-xs font-medium text-danger-fg">
          {error}
        </p>
      )}
    </li>
  )
}
