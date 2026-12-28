import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  dismissDuplicate,
  keepOneDuplicate,
  type DuplicateApplication,
  type DuplicatePair,
  type DuplicateReason,
} from '../api/duplicates'
import { ApiError } from '../lib/api'
import { duplicatesQuery } from '../lib/queries'
import { STANDING_LABELS } from '../types'
import { Button, Drawer, StageBadge, StatusBadge, formatDateTime } from './ui'

const REASON_LABELS: Record<DuplicateReason, string> = {
  ucla_username: 'Same UCLA username',
  email: 'Same email',
  phone: 'Same phone number',
  name: 'Same name',
}

/** How sure the strongest match makes us. A shared name alone is common. */
const STRENGTH: Record<DuplicateReason, string> = {
  ucla_username: 'Almost certainly the same person',
  email: 'Almost certainly the same person',
  phone: 'Likely the same person',
  name: 'Possibly the same person',
}

/**
 * Tells an admin that some applicants may have applied twice (#178), and lets
 * them settle each pair. Shows nothing when there is nothing to look at.
 */
export default function DuplicateWarnings({ cycleId }: { cycleId: string }) {
  const { data: pairs, isError } = useQuery(duplicatesQuery(cycleId))
  const [open, setOpen] = useState(false)
  /** Why the last choice was refused: someone else had settled that pair, so its card may be gone. */
  const [conflict, setConflict] = useState<string | null>(null)

  if (isError) return <p className="text-xs text-danger-fg">Couldn&rsquo;t check for duplicate applicants.</p>
  if (!pairs || (pairs.length === 0 && !open)) return null

  // One wrapper, because the page spaces its children with margins, which would
  // shift the drawer off the edge of the screen.
  return (
    <div>
      {pairs.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/30 bg-warning-bg/60 px-4 py-2.5 text-sm text-slate-700">
          <p>
            <span className="font-semibold">
              {pairs.length} possible duplicate{pairs.length === 1 ? '' : 's'}.
            </span>{' '}
            Some applicants may have applied twice.
          </p>
          <Button variant="secondary" size="sm" onClick={() => {
              setConflict(null)
              setOpen(true)
            }}>
            Review
          </Button>
        </div>
      )}
      {open && (
        <Drawer label="Possible duplicates" onClose={() => setOpen(false)} className="max-w-2xl">
          <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-900">Possible duplicates</h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Nothing changes until you choose. Applicants are not emailed.
              </p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
              Close
            </Button>
          </div>
          <div className="flex-1 space-y-4 overflow-y-auto p-5">
            {conflict && (
              <p className="rounded-lg border border-warning/30 bg-warning-bg/60 px-4 py-2.5 text-sm text-slate-700" role="alert">
                {conflict}
              </p>
            )}
            {pairs.length === 0 && <p className="text-sm text-slate-500">All done. No duplicates left to review.</p>}
            {pairs.map((pair) => (
              <PairCard key={pair.applications.map((a) => a.id).join()} pair={pair} cycleId={cycleId} onConflict={setConflict} />
            ))}
          </div>
        </Drawer>
      )}
    </div>
  )
}

function PairCard({
  pair,
  cycleId,
  onConflict,
}: {
  pair: DuplicatePair
  cycleId: string
  onConflict: (message: string | null) => void
}) {
  const queryClient = useQueryClient()
  const [keeping, setKeeping] = useState<DuplicateApplication | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [a, b] = pair.applications
  const other = keeping?.id === a.id ? b : a

  async function settle(action: () => Promise<void>, withdrew: boolean) {
    setBusy(true)
    setError(null)
    onConflict(null)
    try {
      await action()
      // A withdrawal reaches the roster, groups, grading queues and rankings.
      if (withdrew) await queryClient.invalidateQueries()
      else await queryClient.invalidateQueries({ queryKey: duplicatesQuery(cycleId).queryKey })
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        onConflict(err.message)
        setKeeping(null)
        await queryClient.invalidateQueries()
        return
      }
      setError(err instanceof Error && err.message ? err.message : 'That did not save. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="rounded-xl border border-slate-200" aria-label={`${a.full_name} and ${b.full_name}`}>
      <div className="border-b border-slate-200 bg-slate-50 px-4 py-2.5">
        <p className="text-sm font-semibold text-slate-800">{STRENGTH[pair.reasons[0]]}</p>
        <p className="text-xs text-slate-500">{pair.reasons.map((r) => REASON_LABELS[r]).join(' · ')}</p>
      </div>
      <div className="grid divide-y divide-slate-200 sm:grid-cols-2 sm:divide-x sm:divide-y-0">
        {pair.applications.map((app) => (
          <div key={app.id} className="flex min-w-0 flex-col gap-3 p-4">
            <ApplicationFacts app={app} />
            <Button
              variant="secondary"
              size="sm"
              className="mt-auto"
              disabled={busy || keeping !== null}
              onClick={() => setKeeping(app)}
              aria-label={`Keep this one: ${app.email}`}
            >
              Keep this one
            </Button>
          </div>
        ))}
      </div>
      <div className="border-t border-slate-200 px-4 py-3">
        {error && (
          <p className="mb-2 text-sm text-danger-fg" role="alert">
            {error}
          </p>
        )}
        {keeping ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 flex-1 basis-64 text-sm text-slate-700">
              Withdraw the application from <strong className="break-all">{other.email}</strong>? Any reviews on it
              won&rsquo;t move over, and you can&rsquo;t undo this here.
            </p>
            <div className="flex gap-2">
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setKeeping(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                size="sm"
                disabled={busy}
                onClick={() => settle(() => keepOneDuplicate(keeping.id, other.id), true)}
              >
                {busy ? 'Withdrawing…' : 'Withdraw it'}
              </Button>
            </div>
          </div>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => settle(() => dismissDuplicate([a.id, b.id]), false)}
          >
            Not a duplicate
          </Button>
        )}
      </div>
    </section>
  )
}

function ApplicationFacts({ app }: { app: DuplicateApplication }) {
  const facts: [string, string][] = [
    ['Email', app.email],
    ...(app.account_email && app.account_email.toLowerCase() !== app.email.toLowerCase()
      ? [['Signs in with', app.account_email] as [string, string]]
      : []),
    ['Phone', app.phone || 'Not given'],
    ['Year', `${STANDING_LABELS[app.standing]}, class of ${app.grad_year}`],
    ['Major', app.majors],
    ['Submitted', app.submitted_at ? formatDateTime(app.submitted_at) : 'Not recorded'],
  ]
  return (
    <div className="min-w-0">
      <p className="font-semibold text-slate-900">{app.full_name}</p>
      <div className="mt-1 flex flex-wrap gap-1.5">
        <StageBadge stage={app.stage} />
        <StatusBadge status={app.status} />
      </div>
      <dl className="mt-3 space-y-1.5 text-xs">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className="text-slate-500">{label}</dt>
            <dd className="break-words text-slate-800">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
