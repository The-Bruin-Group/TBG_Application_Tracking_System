import type { InterviewSlot, Interviewer } from '../../api/interviews'
import { XIcon } from '../icons'

/** Admin: who is on one applicant's interview, with adding and removing. */
export function InterviewerEditor({
  person,
  staff,
  disabled,
  onChange,
}: {
  person: InterviewSlot['applicants'][number]
  staff: Interviewer[]
  disabled: boolean
  onChange: (interviewer: Interviewer, on: boolean) => void
}) {
  const { interviewers } = person
  const others = staff.filter((s) => !interviewers.some((i) => i.user_id === s.user_id))
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {interviewers.length === 0 && <span className="font-medium text-warning-fg">Needs someone</span>}
      {interviewers.map((i) => (
        <span
          key={i.user_id}
          className="inline-flex items-center gap-1 rounded-lg bg-slate-100 py-1 pr-1 pl-2.5 text-slate-700"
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
      <select
        aria-label={`Add an interviewer for ${person.full_name}`}
        value=""
        disabled={disabled || others.length === 0}
        onChange={(e) => {
          const chosen = others.find((s) => s.user_id === e.target.value)
          if (chosen) onChange(chosen, true)
        }}
        className="h-10 max-w-full rounded-lg border border-slate-400 bg-field px-3 text-sm text-slate-900 disabled:border-slate-300 disabled:text-slate-500"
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
    </div>
  )
}
