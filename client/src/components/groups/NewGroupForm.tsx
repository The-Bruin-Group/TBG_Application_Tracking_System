import { useState, type FormEvent } from 'react'
import { createPnmGroup, type PnmGroupMember } from '../../api/groups'
import type { Stage } from '../../types'
import { Button, Card } from '../ui'
import { ApplicantPicker } from './ApplicantPicker'

/** Make one group by hand from people who aren't in one yet. */
export function NewGroupForm({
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
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const selected = applicants.filter((a) => chosen.has(a.application_id))

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    try {
      const result = await createPnmGroup(
        cycleId,
        stage,
        selected.map((a) => a.application_id),
      )
      onCreated(
        `Created ${result.label} with ${result.applicants_assigned} applicant${result.applicants_assigned === 1 ? '' : 's'}.`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create the group.')
      setSaving(false)
    }
  }

  return (
    <Card className="px-5 py-4">
      <form onSubmit={handleSubmit} className="space-y-4">
        <h2 className="text-base font-semibold text-slate-900">New group</h2>
        <ApplicantPicker
          legend="Who is in it?"
          applicants={applicants}
          chosen={chosen}
          onChange={setChosen}
          disabled={saving}
        />
        {error && <p className="text-sm text-danger-fg">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={onCancel} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={saving || selected.length === 0}>
            {saving ? 'Creating…' : 'Create group'}
          </Button>
        </div>
      </form>
    </Card>
  )
}
