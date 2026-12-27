import type { InterviewSlot, Interviewer } from '../../api/interviews'
import { interviewerNeed } from '../../lib/interviews'
import { XIcon } from '../icons'

/** Admin: who is on one applicant's interview, with adding and removing. */
export function InterviewerEditor({
  person,
  min,
  max,
  staff,
  disabled,
  onChange,
}: {
  person: InterviewSlot['applicants'][number]
  min: number
  max: number
  staff: Interviewer[]
  disabled: boolean
  onChange: (interviewer: Interviewer, on: boolean) => void
}) {
  const { interviewers } = person
  const need = interviewerNeed(interviewers.length, min, max)
  const others = staff.filter((s) => !interviewers.some((i) => i.user_id === s.user_id))
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <span className={`text-xs font-medium ${need.short ? 'text-warning-fg' : 'text-slate-500'}`}>{need.text}</span>
      {interviewers.map((i) => (
        <span
          key={i.user_id}
          className="inline-flex items-center gap-1 rounded-full bg-slate-100 py-1 pl-2.5 pr-1 text-xs text-slate-700"
        >
          {i.full_name}
          <button
            type="button"
            disabled={disabled}
            aria-label={`Take ${i.full_name} off ${person.full_name}'s interview`}
            onClick={() => onChange(i, false)}
            className="rounded-full p-1 hover:bg-slate-200 disabled:opacity-50"
          >
            <XIcon className="h-3 w-3" />
          </button>
        </span>
      ))}
      {interviewers.length < max && (
        <select
          aria-label={`Add an interviewer for ${person.full_name}`}
          value=""
          disabled={disabled || others.length === 0}
          onChange={(e) => {
            const chosen = others.find((s) => s.user_id === e.target.value)
            if (chosen) onChange(chosen, true)
          }}
          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-bruin-800 focus:ring-1 focus:ring-bruin-800 disabled:text-slate-400"
        >
          <option value="" disabled>
            Add interviewer…
          </option>
          {others.map((s) => (
            <option key={s.user_id} value={s.user_id}>
              {s.full_name}
            </option>
          ))}
        </select>
      )}
    </div>
  )
}
