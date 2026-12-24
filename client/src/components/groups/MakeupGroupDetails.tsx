import { useState, type FormEvent } from 'react'
import { deleteMakeupGroup, updateMakeupGroup, type PnmGroup } from '../../api/groups'
import { fromLocalInput, toLocalInput } from '../../lib/makeups'
import { Button, formatDateTime } from '../ui'
import { MakeupDetailsFields } from './MakeupDetailsFields'

/**
 * A make-up group's time and place, with the admin's controls to change them or
 * delete the group once it is empty.
 */
export function MakeupGroupDetails({
  group,
  canEdit,
  onChanged,
}: {
  group: PnmGroup
  canEdit: boolean
  onChanged: (message: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const [time, setTime] = useState('')
  const [location, setLocation] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function startEditing() {
    setTime(toLocalInput(group.scheduled_at))
    setLocation(group.location ?? '')
    setError(null)
    setEditing(true)
  }

  async function run(action: () => Promise<void>, done: string) {
    setBusy(true)
    setError(null)
    try {
      await action()
      setEditing(false)
      onChanged(done)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That change did not save.')
    } finally {
      setBusy(false)
    }
  }

  function handleSave(e: FormEvent) {
    e.preventDefault()
    void run(
      () =>
        updateMakeupGroup(group.id, {
          scheduled_at: fromLocalInput(time),
          location: location.trim() || null,
        }),
      `Updated ${group.label}.`,
    )
  }

  return (
    <div className="space-y-3 border-b border-slate-200 bg-gold-50/50 px-5 py-3">
      {editing ? (
        // A form, so the browser refuses a half-filled time. Its value reads as
        // blank, which would otherwise save as no time.
        <form onSubmit={handleSave} className="space-y-3">
          <MakeupDetailsFields
            time={time}
            onTimeChange={setTime}
            location={location}
            onLocationChange={setLocation}
            disabled={busy}
          />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => setEditing(false)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-slate-700">
            {group.scheduled_at ? formatDateTime(group.scheduled_at) : 'Time not set'} ·{' '}
            {group.location ?? 'Place not set'}
          </p>
          {canEdit && (
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" onClick={startEditing} disabled={busy}>
                Edit time and place
              </Button>
              {group.members.length === 0 && (
                <Button
                  size="sm"
                  variant="danger"
                  disabled={busy}
                  onClick={() => run(() => deleteMakeupGroup(group.id), `Deleted ${group.label}.`)}
                >
                  Delete group
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      {error && <p className="text-sm text-danger-fg">{error}</p>}
      {canEdit && !editing && !group.scheduled_at && (
        <p className="text-xs text-slate-600">
          Set a time so no-shows can be cleared and graders are sent here by &ldquo;Next group&rdquo;.
        </p>
      )}
      {group.hosts.length === 0 && (
        <p className="text-xs text-slate-600">
          Best hosted by someone who also graded a regular group. Scores are adjusted for harsh and
          easy graders, and that only works when a grader has seen both.
        </p>
      )}
    </div>
  )
}
