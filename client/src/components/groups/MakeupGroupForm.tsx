import { useState } from 'react'
import { createMakeupGroup, type PnmGroupMember } from '../../api/groups'
import { fromLocalInput, MAX_MAKEUP_SIZE } from '../../lib/makeups'
import type { Stage } from '../../types'
import { Button } from '../ui'
import { MakeupDetailsFields } from './MakeupDetailsFields'

/**
 * Choose who missed the round and add a make-up group for them (#175). Only
 * people in no group and not checked in are offered; the server refuses the rest.
 */
export function MakeupGroupForm({
  cycleId,
  stage,
  applicants,
  onCreated,
  onCancel,
}: {
  cycleId: string
  stage: Stage
  applicants: PnmGroupMember[]
  onCreated: (message: string) => void
  onCancel: () => void
}) {
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [time, setTime] = useState('')
  const [location, setLocation] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Someone placed or checked in while the form is open drops out of the count.
  const selected = applicants.filter((a) => chosen.has(a.application_id))
  const full = selected.length >= MAX_MAKEUP_SIZE

  function toggle(id: string) {
    setChosen((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    try {
      const result = await createMakeupGroup({
        cycle_id: cycleId,
        stage,
        application_ids: selected.map((a) => a.application_id),
        scheduled_at: fromLocalInput(time),
        location: location.trim() || null,
      })
      onCreated(
        `Created ${result.label} for ${result.applicants_assigned} applicant${result.applicants_assigned === 1 ? '' : 's'}. Let them know the time and place yourself; the system doesn't email them.`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create the make-up group.')
      setSaving(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4 border-b border-slate-200 px-5 py-4">
      <fieldset disabled={saving}>
        <legend className="text-xs font-medium text-slate-600">
          Who is it for? ({selected.length} chosen, up to {MAX_MAKEUP_SIZE})
        </legend>
        <div className="mt-2 grid max-h-60 gap-1 overflow-y-auto sm:grid-cols-2">
          {applicants.map((a) => {
            const checked = chosen.has(a.application_id)
            return (
              <label
                key={a.application_id}
                className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm text-slate-800 hover:bg-slate-50"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={!checked && full}
                  onChange={() => toggle(a.application_id)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-bruin-600 focus:ring-bruin-500"
                />
                <span className="truncate">{a.full_name}</span>
              </label>
            )
          })}
        </div>
      </fieldset>

      <MakeupDetailsFields
        time={time}
        onTimeChange={setTime}
        location={location}
        onLocationChange={setLocation}
        disabled={saving}
      />

      {error && <p className="text-sm text-danger-fg">{error}</p>}

      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={saving || selected.length === 0}>
          {saving ? 'Creating…' : 'Create make-up group'}
        </Button>
      </div>
    </form>
  )
}
