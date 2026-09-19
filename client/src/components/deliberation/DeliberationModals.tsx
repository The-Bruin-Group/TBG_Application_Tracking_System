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
