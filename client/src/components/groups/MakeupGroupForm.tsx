import { useState } from 'react'
import { createMakeupGroup, type PnmGroupMember } from '../../api/groups'
import { fromLocalInput } from '../../lib/makeups'
import type { Stage } from '../../types'
import { Button } from '../ui'
import { ApplicantPicker } from './ApplicantPicker'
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

  const selected = applicants.filter((a) => chosen.has(a.application_id))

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
      <ApplicantPicker
        legend="Who is it for?"
        applicants={applicants}
        chosen={chosen}
        onChange={setChosen}
        disabled={saving}
      />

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
