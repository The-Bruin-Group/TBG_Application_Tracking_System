import { useEffect, useState, type ReactNode } from 'react'
import type { Application, Referral } from '../types'
import { saveReferral, deleteReferral } from '../api/referrals'
import { Avatar, Button } from './ui'
import { XIcon } from './icons'

interface Props {
  app: Application
  cycleId: string
  currentUserId: string
  /** All referrals in the cycle, so we can resolve this member's one slot. */
  referrals: Referral[]
  forApp?: Referral[]
  mine?: Referral | null
  onChanged: () => void
}

/**
 * The two referral controls that sit in each Applicants row: write your own
 * endorsement of this candidate, and read the ones other members have written.
 *
 * The row itself is clickable (it opens the detail drawer), so every control
 * here stops propagation — a click on a button must not also open the drawer.
 */
export default function ReferralCell({
  app,
  cycleId,
  currentUserId,
  referrals,
  forApp: forAppProp,
  mine: mineProp,
  onChanged,
}: Props) {
  const [mode, setMode] = useState<null | 'write' | 'view'>(null)

  const forApp = forAppProp ?? referrals.filter((r) => r.application_id === app.id)
  const mine = mineProp !== undefined ? mineProp : (referrals.find((r) => r.author_id === currentUserId) ?? null)
  const mineIsHere = mine?.application_id === app.id
  const usedElsewhere = !!mine && !mineIsHere

  return (
    <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
      <Button
        variant={mineIsHere ? 'gold' : 'secondary'}
        size="sm"
        disabled={usedElsewhere}
        title={
          usedElsewhere
            ? 'You have already used your one referral this cycle. Edit or remove it first to refer someone else.'
            : undefined
        }
        onClick={() => setMode('write')}
      >
        {mineIsHere ? 'Edit referral' : 'Refer'}
      </Button>

      <Button variant="ghost" size="sm" onClick={() => setMode('view')}>
        Referrals · {forApp.length}
      </Button>

      {mode === 'write' && (
        <WriteReferralModal
          app={app}
          cycleId={cycleId}
          currentUserId={currentUserId}
          existing={mineIsHere ? mine : null}
          onClose={() => setMode(null)}
          onSaved={() => {
            setMode(null)
            onChanged()
          }}
        />
      )}

      {mode === 'view' && (
        <ViewReferralsModal
          app={app}
          referrals={forApp}
          onClose={() => setMode(null)}
        />
      )}
    </div>
  )
}

/** Shared centered-overlay shell for the two small referral dialogs. */
function ModalShell({
  title,
  subtitle,
  onClose,
  children,
}: {
  title: string
  subtitle?: string
  onClose: () => void
  children: ReactNode
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={(e) => e.stopPropagation()}
    >
      <button className="absolute inset-0 bg-slate-900/25" onClick={onClose} aria-label="Close" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="relative w-full max-w-lg overflow-hidden rounded-2xl bg-white shadow-xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 px-5 py-4">
          <div className="min-w-0">
            <h2 className="font-display text-lg font-semibold text-bruin-900">{title}</h2>
            {subtitle && <p className="truncate text-sm text-slate-500">{subtitle}</p>}
          </div>
          <button
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            aria-label="Close"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}

function WriteReferralModal({
  app,
  cycleId,
  currentUserId,
  existing,
  onClose,
  onSaved,
}: {
  app: Application
  cycleId: string
  currentUserId: string
  existing: Referral | null
  onClose: () => void
  onSaved: () => void
}) {
  const [body, setBody] = useState(existing?.body ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const canSave = body.trim().length > 0 && !busy

  async function handleSave() {
    if (!canSave) return
    setBusy(true)
    setError(null)
    try {
      await saveReferral({ cycleId, applicationId: app.id, authorId: currentUserId, body })
      onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save referral.')
      setBusy(false)
    }
  }

  async function handleRemove() {
    if (!existing) return
    setBusy(true)
    setError(null)
    try {
      await deleteReferral(existing.id)
      onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not remove referral.')
      setBusy(false)
    }
  }

  return (
    <ModalShell
      title={existing ? 'Edit your referral' : 'Write a referral'}
      subtitle={`For ${app.full_name}`}
      onClose={onClose}
    >
      <div className="space-y-4 px-5 py-4">
        <p className="text-xs text-slate-500">
          You get one referral per cycle. Say why you are vouching for this candidate — other
          members and admins will see this along with your name.
        </p>
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={5}
          autoFocus
          placeholder="Why are you referring this candidate?"
          className="w-full resize-y rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm outline-none placeholder:text-slate-400 focus:border-bruin-800 focus:ring-1 focus:ring-bruin-800 transition"
        />
        {error && <p className="text-xs font-medium text-danger">{error}</p>}
        <div className="flex items-center justify-between gap-3">
          {existing ? (
            <Button variant="danger" size="sm" disabled={busy} onClick={handleRemove}>
              Remove
            </Button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" size="sm" disabled={!canSave} onClick={handleSave}>
              {busy ? 'Saving…' : existing ? 'Save changes' : 'Submit referral'}
            </Button>
          </div>
        </div>
      </div>
    </ModalShell>
  )
}

function ViewReferralsModal({
  app,
  referrals,
  onClose,
}: {
  app: Application
  referrals: Referral[]
  onClose: () => void
}) {
  return (
    <ModalShell
      title="Referrals"
      subtitle={`For ${app.full_name} · ${referrals.length} referral${
        referrals.length === 1 ? '' : 's'
      }`}
      onClose={onClose}
    >
      <div className="max-h-[60vh] overflow-y-auto px-5 py-4">
        {referrals.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-400">
            No one has referred this candidate yet.
          </p>
        ) : (
          <ul className="space-y-4">
            {referrals.map((r) => (
              <li key={r.id} className="rounded-xl border border-slate-200 p-3.5">
                <div className="flex items-center gap-2">
                  <Avatar name={r.author_name} size="sm" />
                  <span className="text-sm font-semibold text-slate-800">{r.author_name}</span>
                </div>
                <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-600">
                  {r.body}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </ModalShell>
  )
}
