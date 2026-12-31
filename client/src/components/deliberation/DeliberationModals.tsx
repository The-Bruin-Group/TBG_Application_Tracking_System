import { Button, Dialog } from '../ui'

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
    <Dialog label={`${verb} ${people}?`} onClose={() => !busy && onClose()} className="max-w-md space-y-4 p-6">
      <h3 className="text-xl font-semibold text-slate-900">
        {verb} {people}?
      </h3>
      <ul className="space-y-0.5 text-sm text-slate-700">
        {shown.map((name, i) => (
          <li key={i} className="truncate">
            {name}
          </li>
        ))}
        {n > shown.length && (
          <li className="text-sm text-slate-600">and {n - shown.length} more</li>
        )}
      </ul>
      {flaggedNames.length > 0 && (
        <p className="rounded-xl bg-warning-bg px-4 py-3 text-sm text-warning-fg">
          {flaggedNames.length === 1 ? '1 of these is' : `${flaggedNames.length} of these are`} flagged:{' '}
          {flaggedNames.join(', ')}.
        </p>
      )}
      <p className="text-sm text-slate-600">
        {action === 'reject'
          ? 'They will be marked not selected. You can reset each one from their page here.'
          : isFinalStage
            ? 'They will be marked accepted.'
            : 'They will move to the next round.'}
      </p>
      {error && (
        <p role="alert" className="rounded-xl bg-danger-bg px-4 py-3 text-sm font-medium text-danger-fg">
          {error}
        </p>
      )}
      <div className="flex items-center justify-end gap-2 pt-2">
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button
          variant={action === 'reject' ? 'danger' : 'primary'}
          onClick={onConfirm}
          disabled={busy || n === 0}
        >
          {busy ? 'Working…' : `${verb} ${people}`}
        </Button>
      </div>
    </Dialog>
  )
}
