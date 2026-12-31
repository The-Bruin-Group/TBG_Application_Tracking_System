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
import { ActionMessage } from '../components/ActionMessage'
import { DataTable, PersonCell, type TableColumn } from '../components/DataTable'
import { inputClass, labelClass } from '../components/formClasses'
import { PlusIcon, XIcon } from '../components/icons'
import { Avatar, Button, Dialog, LoadError, LoadWarning, Modal, SearchBox, SectionHeading, Spinner, Tag } from '../components/ui'
import { getSignedAvatarUrls } from '../lib/avatars'

const ASSIGNABLE: { value: Role; label: string }[] = [
  { value: 'admin', label: 'Admin' },
  { value: 'member', label: 'Club member' },
]

/**
 * Team and access — admin only.
 *
 * The role dropdown here is not the security boundary; the Worker is. It checks
 * the role in the database on every request, so a change applies at once.
 *
 * Everyone signs up as an applicant, and this screen is where an admin gives them
 * a club role. That decides who can see applicant information.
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

  const [search, setSearch] = useState('')
  const [adding, setAdding] = useState(false)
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

  const memberCount = rows.length - adminCount
  const term = search.trim().toLowerCase()
  const shown = rows.filter(({ user }) => `${user.full_name} ${user.email}`.toLowerCase().includes(term))
  const removingRow = rows.find((r) => r.user.id === removing)
  const editingRow = rows.find((r) => r.user.id === editing)

  const columns: TableColumn<(typeof rows)[number]>[] = [
    {
      key: 'name',
      label: 'Name',
      cell: ({ user }) => (
        <PersonCell
          name={user.full_name}
          detail={user.id === me.id ? `${user.email} · you` : user.email}
          photo={user.avatar_path ? avatarUrls.get(user.avatar_path) : null}
        />
      ),
    },
    {
      key: 'role',
      label: 'Role',
      cell: ({ user }) => {
        const isMe = user.id === me.id
        const locked = isMe || (user.role === 'admin' && adminCount <= 1)
        return (
          <>
            <select
              value={user.role}
              disabled={locked || saving === user.id}
              onChange={(e) => {
                const role = e.target.value as Role
                if (role === 'applicant') setRemoving(user.id)
                else void changeRole(user.id, role)
              }}
              aria-label={`Role for ${user.full_name}`}
              className={`${inputClass} mt-0! w-48! text-sm!`}
            >
              {ASSIGNABLE.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
              <option value="applicant">Remove club access</option>
            </select>
            {locked && (
              <p className="mt-1 text-xs text-slate-600">
                {isMe ? 'Another admin can change your role' : 'The only admin'}
              </p>
            )}
          </>
        )
      },
    },
    {
      key: 'rename',
      label: '',
      numeric: true,
      cell: ({ user }) => (
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Rename ${user.full_name}`}
          onClick={() => {
            setActionError(null)
            setEditing(user.id)
            setEditName({ first: user.first_name ?? '', last: user.last_name ?? '' })
          }}
        >
          Rename
        </Button>
      ),
    },
  ]
  // Only the resume round hands out work to count.
  if (cycle?.current_stage === 'application') {
    columns.splice(1, 0, {
      key: 'done',
      label: 'Reviews done',
      numeric: true,
      cell: ({ assigned, complete }) => (assigned ? `${complete} of ${assigned}` : '–'),
    })
  }

  return (
    <div className="space-y-6">
      <SectionHeading
        title="Team & Access"
        subtitle={
          team &&
          `${adminCount} ${adminCount === 1 ? 'admin' : 'admins'} and ${memberCount} club ${memberCount === 1 ? 'member' : 'members'}`
        }
        action={
          <Button onClick={() => setAdding(true)}>
            <PlusIcon /> Add someone
          </Button>
        }
      />

      {actionError && !editing && <ActionMessage text={actionError} failed />}

      {error && !team ? (
        <LoadError title="Couldn’t load the team" hint={error} onRetry={() => void refetch()} />
      ) : loading ? (
        <Spinner label="Loading team" />
      ) : (
        <>
          {error && <LoadWarning onRetry={() => void refetch()}>Couldn’t check for changes to the team.</LoadWarning>}
          <SearchBox label="Search the team" value={search} onChange={setSearch} placeholder="Search the team" />
          {shown.length > 0 ? (
            <DataTable label="Team" columns={columns} rows={shown} rowKey={(r) => r.user.id} />
          ) : (
            <p className="text-sm text-slate-600">{term ? 'Nobody on the team matches that.' : 'Nobody has a club role yet.'}</p>
          )}
          <p className="text-sm text-slate-600">
            Admins run the cycle and can grade anyone. Club members grade only who they’re given. To add someone, they
            first need to create an account.
          </p>
        </>
      )}

      {adding && (
        <Dialog label="Add someone" onClose={() => setAdding(false)} className="flex max-h-full max-w-xl flex-col p-7">
          <PromoteExistingForm onPromoted={refetch} onClose={() => setAdding(false)} />
        </Dialog>
      )}

      {editingRow && (
        <Modal title={`Rename ${editingRow.user.full_name}`} onClose={() => setEditing(null)}>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault()
              void saveName(editingRow.user.id)
            }}
          >
            <label className={`${labelClass} block`}>
              First name
              <input
                autoFocus
                value={editName.first}
                onChange={(e) => setEditName({ ...editName, first: e.target.value })}
                className={inputClass}
              />
            </label>
            <label className={`${labelClass} block`}>
              Last name (optional)
              <input
                value={editName.last}
                onChange={(e) => setEditName({ ...editName, last: e.target.value })}
                className={inputClass}
              />
            </label>
            {actionError && (
              <p role="alert" className="text-sm text-danger-fg">
                {actionError}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setEditing(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!editName.first.trim() || saving === editingRow.user.id}>
                {saving === editingRow.user.id ? 'Saving…' : 'Save'}
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {removingRow && (
        <Modal title={`Remove ${removingRow.user.full_name}’s club access?`} onClose={() => setRemoving(null)}>
          <p className="text-sm text-slate-700">Their grading is kept, and you can add them back later.</p>
          {cycle?.current_stage === 'application' && removingRow.assigned > removingRow.complete && (
            <p className="text-sm text-slate-700">
              They have {removingRow.assigned - removingRow.complete} unfinished comparisons. Use Offload backlog in
              Pairwise Generator to hand those on.
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setRemoving(null)} disabled={saving === removingRow.user.id}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => changeRole(removingRow.user.id, 'applicant')}
              disabled={saving === removingRow.user.id}
            >
              {saving === removingRow.user.id ? 'Removing…' : 'Remove access'}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  )
}

/**
 * Search applicants by name or email and raise one to a staff role. This is the
 * only way to grant access: there is no pre-authorized allowlist, so the person
 * must already have signed up. Matching by name and email (not a single address)
 * is what stops the old "invited the wrong email" mistake.
 */
function PromoteExistingForm({ onPromoted, onClose }: { onPromoted: () => void; onClose: () => void }) {
  const [q, setQ] = useState('')
  const [results, setResults] = useState<PromotableUser[]>([])
  const [loading, setLoading] = useState(false)
  const [searched, setSearched] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [roles, setRoles] = useState<Record<string, Role>>({})
  const [confirming, setConfirming] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [added, setAdded] = useState<string | null>(null)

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
    setAdded(null)
    const { error } = await setUserRole(u.id, roles[u.id] ?? 'member')
    setBusy(null)
    setConfirming(null)
    if (error) {
      setError(error)
      return
    }
    setAdded(`${u.full_name || u.email} is now on the team.`)
    // They live on the roster now, so start a new search rather than say nobody matches this one.
    setQ('')
    setResults([])
    setSearched(false)
    onPromoted()
  }

  return (
    <>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">Add someone</h2>
          <p className="mt-1 text-sm text-slate-600">They need an account first. Find it and give it a club role.</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="-mt-2 -mr-3 rounded-full p-3 text-slate-600 hover:bg-slate-100">
          <XIcon className="h-4 w-4" />
        </button>
      </div>
      <SearchBox
        label="Search accounts by name or email"
        value={q}
        onChange={(term) => {
          setQ(term)
          setAdded(null)
        }}
        placeholder="Name or email"
        outlined
        className="mt-5 shrink-0"
      />
      {error && (
        <p role="alert" className="mt-3 text-sm text-danger-fg">
          {error}
        </p>
      )}
      {added && (
        <p role="status" className="mt-3 text-sm text-success-fg">
          {added}
        </p>
      )}

      <div className="mt-3 min-h-40 overflow-y-auto">
        {loading ? (
          <Spinner label="Searching" />
        ) : results.length === 0 ? (
          searched && (
            <p className="py-2 text-sm text-slate-600">
              No account matches that. They have to sign up before you can add them.
            </p>
          )
        ) : (
          <ul className="divide-y divide-slate-100">
            {results.map((row) => (
              <li key={row.id} className="py-3.5">
                <div className="flex flex-wrap items-center gap-3">
                  <Avatar name={row.full_name || row.email} />
                  <div className="min-w-40 flex-1 text-sm wrap-anywhere">
                    <p className="font-semibold text-slate-900">{row.full_name || row.email}</p>
                    <p className="text-slate-600">{row.email}</p>
                    {row.active_application && <Tag tone="warn">Applying this cycle</Tag>}
                  </div>
                  <select
                    aria-label={`Role for ${row.full_name || row.email}`}
                    value={roles[row.id] ?? 'member'}
                    onChange={(e) => setRoles({ ...roles, [row.id]: e.target.value as Role })}
                    className={`${inputClass} mt-0! w-36! text-sm!`}
                  >
                    {ASSIGNABLE.map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                  <Button
                    variant="secondary"
                    onClick={() => (row.active_application ? setConfirming(row.id) : promote(row))}
                    disabled={busy === row.id || confirming === row.id}
                  >
                    {busy === row.id ? 'Adding…' : 'Add'}
                  </Button>
                </div>
                {confirming === row.id && (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-warning-bg px-4 py-3">
                    <p className="text-sm text-warning-fg">They have an application this cycle. Add them anyway?</p>
                    <div className="flex gap-2">
                      <Button variant="ghost" size="sm" onClick={() => setConfirming(null)}>
                        Cancel
                      </Button>
                      <Button size="sm" onClick={() => promote(row)} disabled={busy === row.id}>
                        Yes, add them
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  )
}
