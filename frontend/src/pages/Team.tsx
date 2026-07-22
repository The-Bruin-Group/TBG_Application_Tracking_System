import { useState } from 'react'
import { listTeam, setUserRole } from '../mock/api'
import { useSession } from '../context/SessionContext'
import type { Role, TeamMember } from '../types'
import { useAsync } from '../components/useAsync'
import { Avatar, Card, SectionHeading, Spinner } from '../components/ui'

const ASSIGNABLE: { value: Role; label: string; blurb: string }[] = [
  { value: 'admin', label: 'Admin', blurb: 'Runs the cycle, sees demographics, grades anyone' },
  { value: 'member', label: 'Club member', blurb: 'Grades only their assigned applicants' },
]

/**
 * Team roles — admin only.
 *
 * Changing a role here changes what the UI offers, nothing more. FastAPI has to
 * enforce it independently, or an ex-admin keeps their access by keeping the tab
 * open. The last-admin guard below is a usability guard, not a security one.
 */
export default function Team() {
  const { user: me } = useSession()
  const { data, loading, refetch } = useAsync<TeamMember[]>(listTeam, [])
  const [saving, setSaving] = useState<string | null>(null)

  const rows = data ?? []
  const adminCount = rows.filter((r) => r.user.role === 'admin').length

  async function changeRole(userId: string, role: Role) {
    setSaving(userId)
    await setUserRole(userId, role)
    setSaving(null)
    refetch()
  }

  return (
    <div className="space-y-6">
      <SectionHeading
        title="Team"
        subtitle="Who can grade, and who can run the cycle"
      />

      <div className="grid gap-4 sm:grid-cols-2">
        {ASSIGNABLE.map((role) => (
          <Card key={role.value} className="px-5 py-4">
            <div className="flex items-baseline justify-between">
              <span className="text-sm font-semibold text-slate-900">{role.label}</span>
              <span className="text-2xl font-semibold text-slate-900">
                {rows.filter((r) => r.user.role === role.value).length}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">{role.blurb}</p>
          </Card>
        ))}
      </div>

      <Card>
        {loading ? (
          <Spinner label="Loading team" />
        ) : (
          <ul className="divide-y divide-slate-100">
            {rows.map((row) => {
              const isMe = row.user.id === me.id
              const lastAdmin = row.user.role === 'admin' && adminCount <= 1
              const locked = isMe || lastAdmin

              return (
                <li
                  key={row.user.id}
                  className="flex flex-wrap items-center gap-4 px-5 py-4"
                >
                  <Avatar name={row.user.full_name} />
                  <div className="min-w-48 flex-1">
                    <div className="text-sm font-medium text-slate-900">
                      {row.user.full_name}
                      {isMe && (
                        <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                          You
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500">{row.user.email}</div>
                  </div>

                  <div className="text-right">
                    <div className="text-sm font-semibold text-slate-900">
                      {row.assigned}
                    </div>
                    <div className="text-[11px] uppercase tracking-wide text-slate-500">
                      assigned
                    </div>
                  </div>

                  <div className="text-right">
                    <div className="text-sm font-semibold text-slate-900">
                      {row.submitted}
                    </div>
                    <div className="text-[11px] uppercase tracking-wide text-slate-500">
                      submitted
                    </div>
                  </div>

                  <div className="w-44 text-right">
                    <select
                      value={row.user.role}
                      disabled={locked || saving === row.user.id}
                      onChange={(e) => changeRole(row.user.id, e.target.value as Role)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm text-slate-700 outline-none focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500 disabled:bg-slate-50 disabled:text-slate-400"
                    >
                      {ASSIGNABLE.map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                    {locked && (
                      <div className="mt-1 text-[11px] text-slate-400">
                        {isMe ? 'Cannot change your own role' : 'Last remaining admin'}
                      </div>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </Card>
    </div>
  )
}
