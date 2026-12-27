import { Button, Card, NumberField } from '../ui'

export function CutoffAdvanceModal({
  isOpen,
  onClose,
  cutoffCount,
  setCutoffCount,
  maxAvailable,
  onConfirm,
  busy,
}: {
  isOpen: boolean
  onClose: () => void
  cutoffCount: number
  setCutoffCount: (n: number) => void
  maxAvailable: number
  onConfirm: () => void
  busy: boolean
}) {
  if (!isOpen) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <Card className="w-full max-w-md p-6 shadow-xl space-y-4">
        <h3 className="font-display text-lg font-bold text-bruin-900">
          Advance top-ranked candidates
        </h3>
        <p className="text-xs text-slate-600 leading-relaxed">
          Advances the highest-ranked candidates in the current view.
        </p>
        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-slate-700">
            Number of top candidates to advance:
          </label>
          <NumberField
            min={1}
            max={maxAvailable || 1}
            value={cutoffCount}
            onChange={setCutoffCount}
            aria-label="Number of top candidates to advance"
            className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm outline-none focus:border-bruin-500 tabular"
          />
          <p className="text-[11px] text-slate-400">
            Available in view: {maxAvailable} candidates
          </p>
        </div>
        <div className="flex items-center justify-end gap-2 pt-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </Button>
          <Button
            variant="gold"
            size="sm"
            onClick={onConfirm}
            disabled={busy || maxAvailable === 0}
          >
            {busy ? 'Advancing…' : `Advance Top ${Math.min(cutoffCount, maxAvailable)}`}
          </Button>
        </div>
      </Card>
    </div>
  )
}

/** How many names the confirm dialog lists before "and N more". */
const BATCH_NAMES_SHOWN = 5

/**
 * Confirms a bulk Advance/Accept or Reject before it runs (#170). Both used to
 * fire on one click; with Select all a stray click could decide a whole
 * cohort. The dialog names who is affected so the count can be checked
 * against the people, not just the number.
 */
export function BatchDecisionModal({
  action,
  names,
  flaggedNames = [],
  isFinalStage,
  error,
  onClose,
  onConfirm,
  busy,
}: {
  action: 'advance' | 'reject' | null
  names: string[]
  /** Those of `names` flagged this round (#165): named, not blocked. */
  flaggedNames?: string[]
  isFinalStage: boolean
  /** Why the last try failed. The dialog stays open so it can be tried again. */
  error: string | null
  onClose: () => void
  onConfirm: () => void
  busy: boolean
}) {
  if (!action) return null
  const n = names.length
  const people = `${n} candidate${n === 1 ? '' : 's'}`
  const verb = action === 'reject' ? 'Reject' : isFinalStage ? 'Accept' : 'Advance'
  const shown = names.slice(0, BATCH_NAMES_SHOWN)

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      role="alertdialog"
      aria-modal="true"
    >
      <Card className="w-full max-w-md p-6 shadow-xl space-y-4">
        <h3 className="font-display text-lg font-bold text-bruin-900">
          {verb} {people}?
        </h3>
        <ul className="space-y-0.5 text-sm text-slate-700">
          {shown.map((name, i) => (
            <li key={i} className="truncate">
              {name}
            </li>
          ))}
          {n > shown.length && (
            <li className="text-xs text-slate-500">and {n - shown.length} more</li>
          )}
        </ul>
        {flaggedNames.length > 0 && (
          <p className="rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning-fg">
            {flaggedNames.length === 1 ? '1 of these is' : `${flaggedNames.length} of these are`} flagged:{' '}
            {flaggedNames.join(', ')}.
          </p>
        )}
        <p className="text-xs text-slate-500">
          {action === 'reject'
            ? 'They will be marked Not Selected. Each can be reset from their dossier.'
            : isFinalStage
              ? 'They will be marked Accepted.'
              : 'They will move to the next round.'}
        </p>
        {error && (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-xs font-medium text-danger-fg">
            {error}
          </p>
        )}
        <div className="flex items-center justify-end gap-2 pt-2">
          <Button variant="secondary" size="sm" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant={action === 'reject' ? 'danger' : 'gold'}
            size="sm"
            onClick={onConfirm}
            disabled={busy || n === 0}
          >
            {busy ? 'Working…' : `${verb} ${people}`}
          </Button>
        </div>
      </Card>
    </div>
  )
}
