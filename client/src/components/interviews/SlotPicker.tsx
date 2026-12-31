import { byInterviewDay, interviewTimeRange } from '../../lib/interviews'

export interface PickableTime {
  id: string
  starts_at: string
  minutes: number
  location: string
  is_makeup?: boolean
}

/** An admin's list of times. Picking one acts at once, so it goes back to its prompt afterwards. */
export function SlotPicker({
  label,
  prompt,
  slots,
  disabled,
  onPick,
  className = 'max-w-full',
}: {
  label: string
  prompt: string
  slots: PickableTime[]
  disabled: boolean
  onPick: (slotId: string) => void
  className?: string
}) {
  return (
    <select
      aria-label={label}
      value=""
      disabled={disabled || slots.length === 0}
      onChange={(e) => onPick(e.target.value)}
      className={`h-10 min-w-0 rounded-lg border border-slate-400 bg-field px-3 text-sm text-slate-900 disabled:border-slate-300 disabled:text-slate-500 ${className}`}
    >
      <option value="" disabled>
        {slots.length === 0 ? 'No free times' : prompt}
      </option>
      {byInterviewDay(slots).map(([day, daySlots]) => (
        <optgroup key={day} label={day}>
          {daySlots.map((s) => (
            <option key={s.id} value={s.id}>
              {[interviewTimeRange(s.starts_at, s.minutes), s.location, s.is_makeup && 'Make-up'].filter(Boolean).join(' · ')}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  )
}
