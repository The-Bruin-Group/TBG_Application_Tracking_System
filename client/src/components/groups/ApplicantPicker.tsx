import { useState, type ReactNode } from 'react'
import type { PnmGroupMember } from '../../api/groups'
import { MAX_GROUP_SIZE } from '../../lib/groupMoves'
import { matchesPerson } from '../../lib/personSearch'
import { GRADE_COHORT_LABELS } from '../../types'
import { SearchBox } from '../ui'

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
      <legend className="text-sm font-medium text-slate-900">
        {legend} ({count} chosen, up to {MAX_GROUP_SIZE})
      </legend>
      {/* Enter would otherwise submit the form around it. */}
      <div className="mt-2" onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}>
        <SearchBox outlined label="Search applicants" value={query} onChange={setQuery} placeholder="Search by name or major" />
      </div>
      <div className="mt-2 grid max-h-60 gap-1 overflow-y-auto sm:grid-cols-2">
        {shown.map((a) => {
          const checked = chosen.has(a.application_id)
          return (
            <label
              key={a.application_id}
              className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm text-slate-900 hover:bg-slate-50"
            >
              <input
                type="checkbox"
                checked={checked}
                disabled={!checked && full}
                onChange={() => toggle(a.application_id)}
                className="h-4 w-4"
              />
              <span className="min-w-0 flex-1 truncate">{a.full_name}</span>
              <span className="shrink-0 text-xs text-slate-600">{GRADE_COHORT_LABELS[a.cohort]}</span>
            </label>
          )
        })}
        {shown.length === 0 && <p className="px-2 py-1.5 text-sm text-slate-600">No one matches.</p>}
      </div>
    </fieldset>
  )
}
