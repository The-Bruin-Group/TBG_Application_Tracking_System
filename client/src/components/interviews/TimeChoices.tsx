import type { InterviewTime } from '../../api/interviews'
import { byInterviewDay, interviewTimeRange } from '../../lib/interviews'

/** The free times an applicant can pick from, by day. */
export function TimeChoices({
  name,
  slots,
  chosen,
  onChoose,
  disabled,
}: {
  /** Shared by every list the applicant picks one from, so arrow keys move through them all. */
  name: string
  slots: InterviewTime[]
  chosen: string | null
  onChoose: (id: string) => void
  disabled: boolean
}) {
  return byInterviewDay(slots).map(([day, daySlots]) => (
    <fieldset key={day} disabled={disabled}>
      <legend className="text-sm font-semibold text-slate-700">{day}</legend>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        {daySlots.map((slot) => (
          <label
            key={slot.id}
            className={`flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-sm ${
              chosen === slot.id ? 'border-bruin-800 bg-bruin-50' : 'border-slate-300 bg-card hover:bg-slate-50'
            }`}
          >
            <input type="radio" name={name} checked={chosen === slot.id} onChange={() => onChoose(slot.id)} />
            <span className="min-w-0 wrap-anywhere">
              {interviewTimeRange(slot.starts_at, slot.minutes)}
              {slot.location && <span className="block text-sm text-slate-600">{slot.location}</span>}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  ))
}
