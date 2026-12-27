import { useState } from 'react'
import { Button, Card } from '../ui'

const limitClass =
  'mt-1 block w-20 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 outline-none transition focus:border-bruin-800 focus:ring-1 focus:ring-bruin-800'

/** Admin: how many interviewers each interview needs, and how many it can take. */
export function InterviewerLimits({
  min,
  max,
  disabled,
  onSave,
}: {
  min: number
  max: number
  disabled: boolean
  onSave: (min: number, max: number) => void
}) {
  const [fewest, setFewest] = useState(min)
  const [most, setMost] = useState(max)
  const changed = fewest !== min || most !== max
  return (
    <Card className="px-5 py-4">
      <h2 className="text-sm font-semibold text-slate-900">Interviewers per interview</h2>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="text-xs font-medium text-slate-600">
          At least
          <select value={fewest} onChange={(e) => setFewest(Number(e.target.value))} disabled={disabled} className={limitClass}>
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <label className="text-xs font-medium text-slate-600">
          At most
          <select value={most} onChange={(e) => setMost(Number(e.target.value))} disabled={disabled} className={limitClass}>
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <Button size="sm" disabled={disabled || !changed || fewest > most} onClick={() => onSave(fewest, most)}>
          Save
        </Button>
        {fewest > most && <p className="text-xs text-danger-fg">“At least” can’t be more than “At most”.</p>}
      </div>
    </Card>
  )
}
