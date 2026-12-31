import { useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Application, Referral } from '../types'
import { saveReferral, deleteReferral } from '../api/referrals'
import { Avatar, Button, Dialog } from './ui'
import { XIcon } from './icons'

/** Write a referral for someone, or change the one you wrote. */
export function ReferButton({
  app,
  cycleId,
  mine,
  onChanged,
  className = '',
}: {
  app: Application
  cycleId: string
  /** The one referral this member may have for them. */
  mine: Referral | undefined
  onChanged: () => void
  className?: string
}) {
  const [writing, setWriting] = useState(false)
  return (
    <>
      <button
        type="button"
        onClick={() => setWriting(true)}
        aria-label={`${mine ? 'Edit your referral for' : 'Refer'} ${app.full_name}`}
        className={`shrink-0 cursor-pointer rounded-lg px-2 py-1 font-medium text-bruin-700 hover:bg-bruin-100 ${className}`}
      >
        {mine ? 'Edit yours' : 'Refer'}
      </button>
      {writing && (
        <WriteReferralModal
          app={app}
          cycleId={cycleId}
          existing={mine ?? null}
          onClose={() => setWriting(false)}
          onSaved={() => {
            setWriting(false)
            onChanged()
          }}
        />
      )}
    </>
  )
}

/**
 * Who referred someone, in their row: the names open what they wrote. The refer
 * button waits for the pointer or the keyboard, and always shows on a touch screen.
 *
 * The row itself opens the applicant, so a click in here stops here.
 */
export default function ReferralCell({
  app,
  cycleId,
  currentUserId,
  forApp,
  onChanged,
}: {
  app: Application
  cycleId: string
  currentUserId: string
  forApp: Referral[]
  onChanged: () => void
}) {
  const [reading, setReading] = useState(false)
  const names = forApp.map((r) => r.author_name).join(', ')

  return (
    <div className="flex min-w-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
      {forApp.length > 0 && (
        <button
          type="button"
          onClick={() => setReading(true)}
          title={names}
          aria-label={`Read referrals for ${app.full_name}, by ${names}`}
          className="min-w-0 cursor-pointer truncate rounded py-1 hover:underline"
        >
          {names}
        </button>
      )}
      {app.stage === 'application' && (
        <ReferButton
          app={app}
          cycleId={cycleId}
          mine={forApp.find((r) => r.author_id === currentUserId)}
          onChanged={onChanged}
          className={`opacity-0 focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100 ${forApp.length === 0 ? '-ml-2' : ''}`}
        />
      )}
      {reading && <ViewReferralsModal app={app} referrals={forApp} onClose={() => setReading(false)} />}
    </div>
  )
}

/**
 * Shared centered-overlay shell for the two small referral dialogs. Drawn on the
 * page itself: inside a table cell it would inherit the cell's one-line text.
 */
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
  return createPortal(
    <Dialog label={title} onClose={onClose} closeOnBackdrop className="max-w-lg overflow-hidden">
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
    </Dialog>,
    document.body,
  )
}

function WriteReferralModal({
  app,
  cycleId,
  existing,
  onClose,
  onSaved,
}: {
  app: Application
  cycleId: string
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
      await saveReferral({ cycleId, applicationId: app.id, body })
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
          Say why you are vouching for this candidate — other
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
