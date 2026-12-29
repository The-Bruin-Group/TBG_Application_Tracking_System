import { useState } from 'react'
import type { RoundSession } from '../../api/sessions'
import { interviewTimeRange } from '../../lib/interviews'
import { inputClass, labelClass } from '../formClasses'
import { SlotPicker } from '../interviews/SlotPicker'
import { RejectedTag } from '../RejectedTag'
import { Button, NumberField } from '../ui'

/** One session on the admin page: its place and spots, and who picked it. */
export function SessionRow({
  session,
  others,
  disabled,
  onSave,
  onDelete,
  onMove,
}: {
  session: RoundSession
  /** Sessions with room that someone here could move to. */
  others: RoundSession[]
  disabled: boolean
  onSave: (input: { location: string; capacity: number }) => Promise<boolean>
  onDelete: () => void
  onMove: (person: { application_id: string; full_name: string }, sessionId: string | null) => void
}) {
  const [editing, setEditing] = useState(false)
  const [location, setLocation] = useState(session.location)
  const [capacity, setCapacity] = useState(session.capacity)
  const time = interviewTimeRange(session.starts_at, session.minutes)

  return (
    <li className="space-y-3 py-3">
      <div className="flex items-start justify-between gap-x-4 gap-y-2 max-sm:flex-wrap">
        <div className="min-w-0 wrap-anywhere">
          <p className="text-sm font-medium text-slate-800 tabular">
            {time}
            {session.is_makeup && (
              <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">Make-up</span>
            )}
          </p>
          <p className="text-xs text-slate-500">
            {[session.location, `${session.applicants.length} of ${session.capacity} spots taken`].filter(Boolean).join(' · ')}
          </p>
        </div>
        {!editing && (
          <div className="flex shrink-0 gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={disabled}
              aria-label={`Edit the ${time} session`}
              onClick={() => {
                setLocation(session.location)
                setCapacity(session.capacity)
                setEditing(true)
              }}
            >
              Edit
            </Button>
            {session.applicants.length === 0 && (
              <Button variant="secondary" size="sm" disabled={disabled} aria-label={`Delete the ${time} session`} onClick={onDelete}>
                Delete
              </Button>
            )}
          </div>
        )}
      </div>

      {editing && (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={async (e) => {
            e.preventDefault()
            if (await onSave({ location: location.trim(), capacity })) setEditing(false)
          }}
        >
          <label className={`min-w-40 flex-1 ${labelClass}`}>
            Location
            <input
              type="text"
              value={location}
              maxLength={200}
              disabled={disabled}
              onChange={(e) => setLocation(e.target.value)}
              className={inputClass}
            />
          </label>
          <label className={`w-24 ${labelClass}`}>
            Spots
            <NumberField min={1} max={500} value={capacity} onChange={setCapacity} disabled={disabled} className={inputClass} />
          </label>
          <Button type="submit" size="sm" disabled={disabled}>
            Save
          </Button>
          <Button type="button" variant="secondary" size="sm" disabled={disabled} onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </form>
      )}

      {session.applicants.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs font-semibold text-bruin-800">Who’s coming</summary>
          <ul className="mt-2 divide-y divide-slate-100">
            {session.applicants.map((person) => (
              <li key={person.application_id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="text-sm text-slate-800">
                  {person.full_name}
                  {person.rejected && <RejectedTag />}
                </span>
                <span className="flex min-w-0 max-w-full items-center gap-2">
                  <SlotPicker
                    label={`Move ${person.full_name}`}
                    prompt="Move to…"
                    slots={others}
                    disabled={disabled}
                    onPick={(id) => onMove(person, id)}
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={disabled}
                    aria-label={`Take ${person.full_name} out`}
                    onClick={() => {
                      if (window.confirm(`Take ${person.full_name} out of this session? If they're in one of its groups, they lose that place too.`)) {
                        onMove(person, null)
                      }
                    }}
                  >
                    Take out
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </li>
  )
}
