import { byInterviewDay, interviewTimeRange } from '../../lib/interviews'

interface PickableTime {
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
}: {
  label: string
  prompt: string
  slots: PickableTime[]
  disabled: boolean
  onPick: (slotId: string) => void
}) {
  return (
    <select
      aria-label={label}
      value=""
      disabled={disabled || slots.length === 0}
      onChange={(e) => onPick(e.target.value)}
      className="min-w-0 max-w-full rounded-lg border border-slate-300 bg-field px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-bruin-800 focus:ring-1 focus:ring-bruin-800 disabled:text-slate-400"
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
