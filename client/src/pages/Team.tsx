import { useEffect, useState } from 'react'
import { useAuthedSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import type { Role } from '../types'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { invalidateStaff, teamQuery } from '../lib/queries'
import {
  searchUsers,
  setUserName,
  setUserRole,
  type PromotableUser,
} from '../api/team'
import { Avatar, Button, Card, SectionHeading, Spinner } from '../components/ui'
import { getSignedAvatarUrls } from '../lib/avatars'

const ASSIGNABLE: { value: Role; label: string; blurb: string }[] = [
  { value: 'admin', label: 'Admin', blurb: 'Runs the cycle and grades anyone' },
  { value: 'member', label: 'Club member', blurb: 'Grades only their assigned applicants' },
]

/**
 * Team and access — admin only.
 *
 * The role dropdown here is not the security boundary; the database is. What it
 * changes is what the app offers, and every one of those permissions is checked
 * again server-side on each request.
 *
 * The invite list is the more important half. Nobody can hold a club role
 * without being on it, so this is where "who can see applicant information" is
 * actually decided.
 */
export default function Team() {
  const { user: me } = useAuthedSession()
  const { cycle } = useCycle()

  // Shared with the pairwise generator's reviewer list (lib/queries.ts).
  // Every role or name change below goes through invalidateStaff, which
  // refetches this and marks the staff directory stale for the other screens.
  const queryClient = useQueryClient()
  const refetch = () => invalidateStaff(queryClient)
  const {
    data: team,
    isLoading: loading,
    error: teamError,
  } = useQuery(teamQuery(cycle?.id, cycle?.current_stage ?? null))
  // The banner renders this as text; useQuery hands back an Error.
  const error = teamError instanceof Error ? teamError.message : null

  const [saving, setSaving] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  /** Whose club access is about to be taken away. */
  const [removing, setRemoving] = useState<string | null>(null)

  // Admin name repair. Invites made before the form collected first/last could
  // land a mangled name, and the owner may not have signed in to fix it.
  const [editing, setEditing] = useState<string | null>(null)
  const [editName, setEditName] = useState({ first: '', last: '' })

  async function saveName(userId: string) {
    setSaving(userId)
    setActionError(null)
    const { error } = await setUserName(userId, editName.first, editName.last)
    if (error) setActionError(error)
    else {
      setEditing(null)
      await refetch()
    }
    setSaving(null)
  }

  const rows = team ?? []

  // One batch signing request for the whole roster rather than one per row.
  const [avatarUrls, setAvatarUrls] = useState<Map<string, string>>(new Map())
  const avatarKey = rows.map((r) => r.user.avatar_path ?? '').join(',')
  useEffect(() => {
    let active = true
    getSignedAvatarUrls(rows.map((r) => r.user.avatar_path)).then((map) => {
      if (active) setAvatarUrls(map)
    })
    return () => {
      active = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [avatarKey])
  const adminCount = rows.filter((r) => r.user.role === 'admin').length

  async function changeRole(userId: string, role: Role) {
    setSaving(userId)
    setActionError(null)
    const { error } = await setUserRole(userId, role)
    if (error) setActionError(error)
    setRemoving(null)
    setSaving(null)
    refetch()
  }

  return (
    <div className="space-y-6">
      <SectionHeading
        title="Team & Access"
        subtitle="Roles and access"
      />

      {(error || actionError) && (
        <Card className="border-danger/30 bg-danger-bg">
          <p className="text-sm text-danger-fg">{actionError ?? error}</p>
        </Card>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        {ASSIGNABLE.map((role) => (
          <Card key={role.value} className="px-5 py-4">
            <div className="flex items-baseline justify-between">
              <span className="text-sm font-semibold text-slate-900">{role.label}</span>
              <span className="tabular text-2xl font-semibold text-slate-900">
                {rows.filter((r) => r.user.role === role.value).length}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">{role.blurb}</p>
          </Card>
        ))}
      </div>

      {/* ---- promote an existing account --------------------------------- */}
      <Card className="px-0 py-0">
        <div className="border-b border-slate-200 px-5 py-4">
          <h3 className="text-base font-semibold text-slate-900">Add an existing member</h3>
          <p className="text-sm text-slate-500">
            Find an account below and give them a club role.
          </p>
        </div>

        <PromoteExistingForm onPromoted={refetch} />
      </Card>

      {/* ---- the roster -------------------------------------------------- */}
      <Card className="px-0 py-0">
        <div className="border-b border-slate-200 px-5 py-4">
          <h3 className="text-base font-semibold text-slate-900">Roster</h3>
          <p className="text-sm text-slate-500">
            People with an account and a club role
            {cycle ? `, and their workload in ${cycle.name}` : ''}.
          </p>
        </div>

        {loading ? (
          <div className="px-5 py-6">
            <Spinner label="Loading team" />
          </div>
        ) : rows.length === 0 ? (
          <p className="px-5 py-6 text-sm text-slate-600">
            Nobody holds a club role yet. Invite someone below.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {rows.map((row) => {
              const isMe = row.user.id === me.id
              const lastAdmin = row.user.role === 'admin' && adminCount <= 1
              const locked = isMe || lastAdmin

              return (
                <li key={row.user.id} className="flex flex-wrap items-center gap-4 px-5 py-4">
                  <Avatar
                    name={row.user.full_name}
                    headshotUrl={
                      row.user.avatar_path ? avatarUrls.get(row.user.avatar_path) : null
                    }
                  />
                  <div className="min-w-0 flex-1">
                    {editing === row.user.id ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          aria-label="First name"
                          value={editName.first}
                          onChange={(e) => setEditName({ ...editName, first: e.target.value })}
                          className="w-32 rounded-md border border-slate-300 px-2 py-1 text-sm"
                        />
                        <input
                          aria-label="Last name"
                          value={editName.last}
                          onChange={(e) => setEditName({ ...editName, last: e.target.value })}
                          className="w-32 rounded-md border border-slate-300 px-2 py-1 text-sm"
                        />
                        <Button
                          onClick={() => saveName(row.user.id)}
                          disabled={!editName.first.trim() || saving === row.user.id}
                        >
                          {saving === row.user.id ? 'Saving…' : 'Save'}
                        </Button>
                        <button
                          type="button"
                          onClick={() => setEditing(null)}
                          className="text-sm text-slate-500 hover:text-slate-800"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-800">{row.user.full_name}</span>
                        {isMe && (
                          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                            You
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setEditing(row.user.id)
                            setEditName({
                              first: row.user.first_name ?? '',
                              last: row.user.last_name ?? '',
                            })
                          }}
                          className="text-xs font-medium text-bruin-700 hover:underline"
                        >
                          Rename
                        </button>
                      </div>
                    )}
                    <p className="truncate text-sm text-slate-500">{row.user.email}</p>
                  </div>

                  {/* Only the resume round hands out work to count. */}
                  {cycle?.current_stage === 'application' && (
                    <div className="text-right text-sm text-slate-600">
                      <div className="tabular text-slate-800">
                        {row.complete}/{row.assigned}
                      </div>
                      <div className="text-xs text-slate-500">reviews done</div>
                    </div>
                  )}

                  <div className="flex flex-col items-end gap-1">
                    <select
                      value={row.user.role}
                      disabled={locked || saving === row.user.id}
                      onChange={(e) => {
                        const role = e.target.value as Role
                        if (role === 'applicant') setRemoving(row.user.id)
                        else {
                          setRemoving(null)
                          changeRole(row.user.id, role)
                        }
                      }}
                      aria-label={`Role for ${row.user.full_name}`}
                      className="rounded-md border border-slate-300 px-2.5 py-1.5 text-sm text-slate-700 disabled:bg-slate-50 disabled:text-slate-400"
                    >
                      {ASSIGNABLE.map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                      <option value="applicant">Remove club access</option>
                    </select>
                    {locked && (
                      <span className="text-[11px] text-slate-400">
                        {isMe ? 'Ask another admin' : 'Last admin'}
                      </span>
                    )}
                  </div>
                  {removing === row.user.id && (
                    <div
                      role="alert"
                      className="flex w-full flex-wrap items-center gap-3 rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-sm text-warning-fg"
                    >
                      <span className="min-w-0 flex-1">
                        Remove {row.user.full_name}’s club access? Their grading is kept, and you can add them back
                        above.
                        {cycle?.current_stage === 'application' && row.assigned > row.complete &&
                          ` They have ${row.assigned - row.complete} unfinished comparisons: use Offload backlog in Pairwise Generator to hand those on.`}
                      </span>
                      <Button size="sm" variant="danger" onClick={() => changeRole(row.user.id, 'applicant')} disabled={saving === row.user.id}>
                        {saving === row.user.id ? 'Removing…' : 'Remove access'}
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => setRemoving(null)} disabled={saving === row.user.id}>
                        Cancel
                      </Button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </Card>
    </div>
  )
}

/**
 * Search applicants by name or email and raise one to a staff role. This is the
 * only way to grant access: there is no pre-authorized allowlist, so the person
 * must already have signed up. Matching by name and email (not a single address)
 * is what stops the old "invited the wrong email" mistake.
 */
function PromoteExistingForm({ onPromoted }: { onPromoted: () => void }) {
  const [q, setQ] = useState('')
  const [results, setResults] = useState<PromotableUser[]>([])
  const [loading, setLoading] = useState(false)
  const [searched, setSearched] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [roles, setRoles] = useState<Record<string, Role>>({})
  const [confirming, setConfirming] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  // Debounced search; a term under two characters clears the list rather than
  // asking the server to match everything.
  useEffect(() => {
    const term = q.trim()
    if (term.length < 2) {
      setResults([])
      setSearched(false)
      setLoading(false)
      return
    }
    setLoading(true)
    const timer = setTimeout(async () => {
      try {
        const rows = await searchUsers(term)
        setResults(rows)
        setSearched(true)
        setError(null)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Search failed')
      } finally {
        setLoading(false)
      }
    }, 300)
    return () => clearTimeout(timer)
  }, [q])

  async function promote(u: PromotableUser) {
    setBusy(u.id)
    setError(null)
    const { error } = await setUserRole(u.id, roles[u.id] ?? 'member')
    setBusy(null)
    setConfirming(null)
    if (error) {
      setError(error)
      return
    }
    // Drop the promoted person from the list; they now live on the roster below.
    setResults((rs) => rs.filter((r) => r.id !== u.id))
    onPromoted()
  }

  const field =
    'w-full rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-bruin-500'

  return (
    <>
      <div className="border-b border-slate-200 bg-slate-50/60 px-5 py-4">
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-slate-600">
            Search applicants by name or email
          </span>
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="e.g. John, or johndoe@g.ucla.edu"
            className={field}
          />
        </label>
        {error && <p className="mt-2 text-sm text-danger-fg">{error}</p>}
      </div>

      {loading ? (
        <div className="px-5 py-6">
          <Spinner label="Searching" />
        </div>
      ) : searched && results.length === 0 ? (
        <p className="px-5 py-6 text-sm text-slate-600">
          No applicant accounts match that. They have to sign up before they can be made staff.
        </p>
      ) : results.length === 0 ? (
        <p className="px-5 py-6 text-sm text-slate-600">
          Type a name or email to find someone to promote.
        </p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {results.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
              <Avatar name={row.full_name || row.email} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-slate-800">{row.full_name || row.email}</span>
                  {row.active_application && (
                    <span className="rounded-full bg-warning-bg px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-warning-fg">
                      Applying this cycle
                    </span>
                  )}
                </div>
                <p className="truncate text-sm text-slate-500">
                  {row.email}
                </p>
              </div>

              {confirming === row.id ? (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-warning-fg">
                    Has an application this cycle — promote anyway?
                  </span>
                  <Button size="sm" onClick={() => promote(row)} disabled={busy === row.id}>
                    {busy === row.id ? 'Promoting…' : 'Yes, promote'}
                  </Button>
                  <button
                    type="button"
                    onClick={() => setConfirming(null)}
                    className="text-sm text-slate-500 hover:text-slate-800"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <select
                    aria-label="Role"
                    value={roles[row.id] ?? 'member'}
                    onChange={(e) => setRoles({ ...roles, [row.id]: e.target.value as Role })}
                    className="rounded-md border border-slate-300 px-2.5 py-1.5 text-sm text-slate-700"
                  >
                    {ASSIGNABLE.map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                  <Button
                    size="sm"
                    onClick={() => (row.active_application ? setConfirming(row.id) : promote(row))}
                    disabled={busy === row.id}
                  >
                    {busy === row.id ? 'Promoting…' : 'Promote'}
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
