import { useState } from 'react'
import { addInterviewSlots } from '../../api/interviews'
import { interviewStarts } from '../../lib/interviews'
import { Button, Card, NumberField } from '../ui'

const inputClass =
  'mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 outline-none transition focus:border-bruin-800 focus:ring-1 focus:ring-bruin-800'
const labelClass = 'text-xs font-medium text-slate-600'

/** The most times one request may add; the server refuses more. */
const MAX_TIMES = 100

/** Fill a stretch of one day with back-to-back interview times. */
export function InterviewSlotForm({ cycleId, onAdded }: { cycleId: string; onAdded: (message: string) => Promise<void> }) {
  const [date, setDate] = useState('')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [minutes, setMinutes] = useState(30)
  const [capacity, setCapacity] = useState(1)
  const [location, setLocation] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const starts = interviewStarts(date, start, end, minutes)
  const complete = date !== '' && start !== '' && end !== ''

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    try {
      await addInterviewSlots({ cycle_id: cycleId, starts_at: starts, minutes, location: location.trim(), capacity })
      await onAdded(`Added ${starts.length} time${starts.length === 1 ? '' : 's'}.`)
      // The rest stays, ready for the next day at the same hours.
      setDate('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the times.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card className="px-5 py-4">
      <form onSubmit={handleSubmit} className="space-y-4">
        <h2 className="text-sm font-semibold text-slate-900">Add times</h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          <label className={labelClass}>
            Date
            <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} disabled={saving} className={inputClass} />
          </label>
          <label className={labelClass}>
            From
            <input type="time" required value={start} onChange={(e) => setStart(e.target.value)} disabled={saving} className={inputClass} />
          </label>
          <label className={labelClass}>
            Until
            <input type="time" required value={end} onChange={(e) => setEnd(e.target.value)} disabled={saving} className={inputClass} />
          </label>
          <label className={labelClass}>
            Minutes each
            <NumberField min={5} max={240} value={minutes} onChange={setMinutes} disabled={saving} className={inputClass} />
          </label>
          <label className={labelClass}>
            Interviews at once
            <NumberField min={1} max={50} value={capacity} onChange={setCapacity} disabled={saving} className={inputClass} />
          </label>
          <label className={labelClass}>
            Location
            <input
              type="text"
              value={location}
              maxLength={200}
              onChange={(e) => setLocation(e.target.value)}
              disabled={saving}
              className={inputClass}
            />
          </label>
        </div>
        {error && (
          <p role="alert" className="text-sm text-danger-fg">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-slate-500">
            {!complete
              ? 'Times are Los Angeles time.'
              : starts.length === 0
                ? 'No interview fits between those times.'
                : starts.length > MAX_TIMES
                  ? `That makes ${starts.length} times. Add ${MAX_TIMES} or fewer at once.`
                  : `${starts.length} time${starts.length === 1 ? '' : 's'}, room for ${starts.length * capacity} applicant${starts.length * capacity === 1 ? '' : 's'}.`}
          </p>
          <Button type="submit" size="sm" disabled={saving || starts.length === 0 || starts.length > MAX_TIMES}>
            {saving ? 'Adding…' : 'Add times'}
          </Button>
        </div>
      </form>
    </Card>
  )
}
