import { useState } from 'react'
import { drawSessionGroups, type PnmGroup, type PnmGroupMember } from '../../api/groups'
import type { RoundSession } from '../../api/sessions'
import { confirmingNotes } from '../../lib/confirmingNotes'
import { planGroups, planSummary, type GroupPlan } from '../../lib/groupPlan'
import { interviewDay, interviewTimeRange } from '../../lib/interviews'
import { Button, NumberField, Tag } from '../ui'

/** A session's time and place, and drawing its groups (admin). The groups themselves go below it. */
export function SessionDraw({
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
    <div>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div>
          <h2 className="flex flex-wrap items-center gap-2 text-xl font-semibold text-slate-900">
            {when}
            {session.is_makeup && <Tag>Make-up</Tag>}
          </h2>
          <p className="text-sm wrap-anywhere text-slate-700">
            {[
              session.location,
              `${people.length} signed up`,
              drawn ? `${groups.length} group${groups.length === 1 ? '' : 's'}` : people.length > 0 && 'not drawn yet',
              drawn && waiting.length > 0 && `${waiting.length} not in a group`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        {canDraw && people.length > 0 && (
          <div className="flex flex-wrap items-center gap-3">
            {choosing && plan && (
              <>
                <GroupCount plan={plan} onChange={setWanted} disabled={busy} />
                <Button variant={redrawing ? 'danger' : 'primary'} onClick={draw} disabled={busy} aria-label={`Draw groups for ${when}`}>
                  {busy ? 'Drawing…' : redrawing ? 'Delete and draw again' : drawn ? `Group the other ${waiting.length}` : 'Draw groups'}
                </Button>
              </>
            )}
            {drawn && (redrawing || canRedraw) && (
              <Button
                variant="secondary"
                disabled={busy}
                aria-label={redrawing ? undefined : `Draw groups again for ${when}`}
                onClick={() => {
                  setRedrawing(!redrawing)
                  setWanted(null)
                  setError(null)
                }}
              >
                {redrawing ? 'Cancel' : 'Draw again'}
              </Button>
            )}
          </div>
        )}
      </div>
      {canDraw && choosing && plan && (
        <p className="mt-1.5 text-sm text-slate-600">
          {redrawing && 'This deletes the session’s groups, hosts and grading assignments and starts over. '}
          {planSummary(plan)}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-1.5 text-sm font-medium text-danger-fg">
          {error}
        </p>
      )}
    </div>
  )
}

export function GroupCount({ plan, onChange, disabled }: { plan: GroupPlan; onChange: (groups: number) => void; disabled: boolean }) {
  return (
    <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
      Groups
      <NumberField
        min={plan.min}
        max={plan.max}
        value={plan.groups}
        onChange={onChange}
        disabled={disabled}
        className="h-10 w-16 rounded-lg border border-slate-400 bg-field px-3 text-sm text-slate-900"
      />
    </label>
  )
}
