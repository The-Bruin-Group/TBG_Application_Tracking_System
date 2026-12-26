import { useState, type ReactNode } from 'react'
import type { PnmGroupMember } from '../../api/groups'
import { MAX_GROUP_SIZE } from '../../lib/groupMoves'
import { matchesPerson } from '../../lib/personSearch'
import { GRADE_COHORT_LABELS } from '../../types'

/** The checklist both group forms choose people from, with a search box. */
export function ApplicantPicker({
  legend,
  applicants,
  chosen,
  onChange,
  disabled,
}: {
  legend: ReactNode
  applicants: PnmGroupMember[]
  chosen: ReadonlySet<string>
  onChange: (chosen: Set<string>) => void
  disabled: boolean
}) {
  const [query, setQuery] = useState('')
  // Someone placed or checked in while the form is open drops out of the count.
  const count = applicants.filter((a) => chosen.has(a.application_id)).length
  const full = count >= MAX_GROUP_SIZE
  const shown = applicants.filter((a) => matchesPerson({ full_name: a.full_name, major: a.majors }, query))

  function toggle(id: string) {
    const next = new Set(chosen)
    if (!next.delete(id)) next.add(id)
    onChange(next)
  }

  return (
    <fieldset disabled={disabled}>
      <legend className="text-xs font-medium text-slate-600">
        {legend} ({count} chosen, up to {MAX_GROUP_SIZE})
      </legend>
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        // Enter would otherwise submit the form around it.
        onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
        placeholder="Search by name or major"
        aria-label="Search applicants"
        className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-800 outline-none transition focus:border-bruin-800 focus:ring-1 focus:ring-bruin-800"
      />
      <div className="mt-2 grid max-h-60 gap-1 overflow-y-auto sm:grid-cols-2">
        {shown.map((a) => {
          const checked = chosen.has(a.application_id)
          return (
            <label
              key={a.application_id}
              className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm text-slate-800 hover:bg-slate-50"
            >
              <input
                type="checkbox"
                checked={checked}
                disabled={!checked && full}
                onChange={() => toggle(a.application_id)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-bruin-600 focus:ring-bruin-500"
              />
              <span className="min-w-0 flex-1 truncate">{a.full_name}</span>
              <span className="shrink-0 text-[11px] text-slate-500">{GRADE_COHORT_LABELS[a.cohort]}</span>
            </label>
          )
        })}
        {shown.length === 0 && <p className="px-2 py-1.5 text-sm text-slate-500">No one matches.</p>}
      </div>
    </fieldset>
  )
}
