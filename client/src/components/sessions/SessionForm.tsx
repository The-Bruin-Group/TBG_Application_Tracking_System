import { useState } from 'react'
import { addSession, type SessionStage } from '../../api/sessions'
import { fromCampusTime } from '../../lib/interviews'
import { inputClass, labelClass } from '../formClasses'
import { Button, Card, NumberField } from '../ui'

/** Add one session. Only coffee chats can be make-ups. */
export function SessionForm({
  cycleId,
  stage,
  onAdded,
}: {
  cycleId: string
  stage: SessionStage
  onAdded: (message: string) => Promise<void>
}) {
  const [isMakeup, setIsMakeup] = useState(false)
  const [date, setDate] = useState('')
  const [start, setStart] = useState('')
  const [minutes, setMinutes] = useState(60)
  const [capacity, setCapacity] = useState(20)
  const [location, setLocation] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const startsAt = fromCampusTime(date, start)
    if (!startsAt) {
      setError('That time doesn’t exist on that day. Pick another.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await addSession({
        cycle_id: cycleId,
        stage,
        is_makeup: isMakeup,
        starts_at: startsAt,
        minutes,
        location: location.trim(),
        capacity,
      })
      await onAdded('Added the session.')
      // The rest stays, ready for the next one like it.
      setStart('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the session.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card className="px-5 py-4">
      <form onSubmit={handleSubmit} className="space-y-4">
        <h2 className="text-sm font-semibold text-slate-900">Add a session</h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          {stage === 'coffee_chat' && (
            <label className={labelClass}>
              Kind
              <select
                value={isMakeup ? 'makeup' : 'regular'}
                onChange={(e) => setIsMakeup(e.target.value === 'makeup')}
                disabled={saving}
                className={inputClass}
              >
                <option value="regular">Coffee chat</option>
                <option value="makeup">Make-up coffee chat</option>
              </select>
            </label>
          )}
          <label className={labelClass}>
            Date
            <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} disabled={saving} className={inputClass} />
          </label>
          <label className={labelClass}>
            Starts
            <input type="time" required value={start} onChange={(e) => setStart(e.target.value)} disabled={saving} className={inputClass} />
          </label>
          <label className={labelClass}>
            Minutes
            <NumberField min={5} max={480} value={minutes} onChange={setMinutes} disabled={saving} className={inputClass} />
          </label>
          <label className={labelClass}>
            Spots
            <NumberField min={1} max={500} value={capacity} onChange={setCapacity} disabled={saving} className={inputClass} />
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
          <p className="text-xs text-slate-500">Times are Los Angeles time.</p>
          <Button type="submit" size="sm" disabled={saving}>
            {saving ? 'Adding…' : 'Add session'}
          </Button>
        </div>
      </form>
    </Card>
  )
}
