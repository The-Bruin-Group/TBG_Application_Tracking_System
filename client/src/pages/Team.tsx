import { useEffect, useState } from 'react'
import { useAuthedSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import type { Role } from '../types'
import { useAsync } from '../components/useAsync'
import {
  inviteStaff,
  listAllowlist,
  listTeam,
  revokeInvite,
  setUserName,
  setUserRole,
  type AllowlistRow,
  type TeamRow,
} from '../api/team'
import { Avatar, Button, Card, SectionHeading, Spinner, formatDate } from '../components/ui'
import { getSignedAvatarUrls } from '../lib/avatars'

const ASSIGNABLE: { value: Role; label: string; blurb: string }[] = [
  { value: 'admin', label: 'Admin', blurb: 'Runs the cycle, sees demographics, grades anyone' },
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

  // Workload is the resume round's pairwise queue. Later rounds are claimed a
  // group at a time, so there is no per-grader load to show.
  const showWorkload = cycle?.current_stage === 'application'

  const {
    data: team,
    loading,
    error,
    refetch,
  } = useAsync<TeamRow[]>(
    () => listTeam(cycle?.id ?? null, cycle?.current_stage ?? null),
    [cycle?.id, cycle?.current_stage],
  )

  const {
    data: allowlist,
    loading: allowLoading,
    refetch: refetchAllowlist,
  } = useAsync<AllowlistRow[]>(listAllowlist, [])

  const [saving, setSaving] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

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
  const invites = allowlist ?? []
  const adminCount = rows.filter((r) => r.user.role === 'admin').length

  async function changeRole(userId: string, role: Role) {
    setSaving(userId)
    setActionError(null)
    const { error } = await setUserRole(userId, role)
    if (error) setActionError(error)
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

      <div className="grid gap-4 sm:grid-cols-3">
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
        <Card className="px-5 py-4">
          <div className="flex items-baseline justify-between">
            <span className="text-sm font-semibold text-slate-900">Invited</span>
            <span className="tabular text-2xl font-semibold text-slate-900">
              {invites.filter((i) => !i.claimed_at).length}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-slate-500">Allowed to join, not signed up yet</p>
        </Card>
      </div>

      {/* ---- the roster -------------------------------------------------- */}
      <Card className="px-0 py-0">
        <div className="border-b border-slate-200 px-5 py-4">
          <h3 className="text-base font-semibold text-slate-900">Roster</h3>
          <p className="text-sm text-slate-500">
            People with an account and a club role
            {showWorkload && cycle ? `, and their comparisons in ${cycle.name}` : ''}.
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

                  {showWorkload && (
                    <div className="text-right text-sm text-slate-600">
                      <div className="tabular text-slate-800">
                        {row.complete}/{row.assigned}
                      </div>
                      <div className="text-xs text-slate-500">comparisons done</div>
                    </div>
                  )}

                  <div className="flex flex-col items-end gap-1">
                    <select
                      value={row.user.role}
                      disabled={locked || saving === row.user.id}
                      onChange={(e) => changeRole(row.user.id, e.target.value as Role)}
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
                </li>
              )
            })}
          </ul>
        )}
      </Card>

      {/* ---- the allowlist ----------------------------------------------- */}
      <Card className="px-0 py-0">
        <div className="border-b border-slate-200 px-5 py-4">
          <h3 className="text-base font-semibold text-slate-900">Who is allowed to join</h3>
          <p className="text-sm text-slate-500">
            Only these addresses can hold a club role. Anyone else who signs up gets an
            applicant account and sees nothing but their own application.
          </p>
        </div>

        <InviteForm
          onDone={() => {
            refetchAllowlist()
            refetch()
          }}
        />

        {allowLoading ? (
          <div className="px-5 py-6">
            <Spinner label="Loading invitations" />
          </div>
        ) : invites.length === 0 ? (
          <p className="px-5 py-6 text-sm text-slate-600">
            No invitations yet. Anyone added here gets their role automatically when they
            create an account.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {invites.map((row) => (
              <li key={row.email} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-800">
                      {row.full_name || row.email}
                    </span>
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-slate-600">
                      {row.role === 'admin' ? 'Admin' : 'Member'}
                    </span>
                    {row.claimed_at ? (
                      <span className="rounded-full bg-success-bg px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-success-fg">
                        Joined
                      </span>
                    ) : (
                      <span className="rounded-full bg-warning-bg px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-warning-fg">
                        Awaiting signup
                      </span>
                    )}
                  </div>
                  <p className="truncate text-sm text-slate-500">
                    {row.full_name ? `${row.email} · ` : ''}
                    {row.claimed_at
                      ? `joined ${formatDate(row.claimed_at)}`
                      : `invited ${formatDate(row.invited_at)}`}
                  </p>
                </div>

                {!row.claimed_at && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={async () => {
                      await revokeInvite(row.email)
                      refetchAllowlist()
                    }}
                  >
                    Withdraw
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  )
}

function InviteForm({ onDone }: { onDone: () => void }) {
  const [form, setForm] = useState({ email: '', firstName: '', lastName: '', role: 'member' as Role })
  const [error, setError] = useState<string | null>(null)
  const [warning, setWarning] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const field =
    'w-full rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-bruin-500'

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    setWarning(null)
    const { error, warning } = await inviteStaff(form)
    setBusy(false)
    if (error) setError(error)
    else {
      setForm({ email: '', firstName: '', lastName: '', role: 'member' })
      if (warning) setWarning(warning)
      onDone()
    }
  }

  return (
    <form onSubmit={submit} className="border-b border-slate-200 bg-slate-50/60 px-5 py-4">
      <div className="grid gap-3 sm:grid-cols-[2fr_1.2fr_1.2fr_1fr_auto] sm:items-end">
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-slate-600">Email</span>
          <input
            required
            type="email"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
            placeholder="them@bruingroup.org"
            className={field}
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-slate-600">
            First name <span className="text-slate-400">(optional)</span>
          </span>
          <input
            value={form.firstName}
            onChange={(e) => setForm({ ...form, firstName: e.target.value })}
            className={field}
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-slate-600">
            Last name <span className="text-slate-400">(optional)</span>
          </span>
          <input
            value={form.lastName}
            onChange={(e) => setForm({ ...form, lastName: e.target.value })}
            className={field}
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-slate-600">Role</span>
          <select
            value={form.role}
            onChange={(e) => setForm({ ...form, role: e.target.value as Role })}
            className={field}
          >
            <option value="member">Club member</option>
            <option value="admin">Admin</option>
          </select>
        </label>
        <Button type="submit" disabled={busy}>
          {busy ? 'Inviting…' : 'Invite'}
        </Button>
      </div>
      {error && <p className="mt-2 text-sm text-danger-fg">{error}</p>}
      {warning && <p className="mt-2 text-sm text-warning-fg">{warning}</p>}
      <p className="mt-2 text-xs text-slate-500">
        They keep their role the moment they create an account with this address. An invitation
        email is sent automatically.
      </p>
    </form>
  )
}
