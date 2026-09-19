import { useCallback, useRef, useState } from 'react'
import { ChevronDown, Download } from 'lucide-react'
import { useDismiss } from './useDismiss'

export type DecisionExportGroup = 'advancing' | 'rejected' | 'undecided'

/**
 * "Export" dropdown for the Email and Deliberation pages: one CSV per decision
 * group. A group with nobody in it stays listed but disabled, so the count
 * explains why.
 */
export function ExportDecisionsMenu({
  advancingCount,
  rejectedCount,
  undecidedCount,
  disabled,
  onExport,
}: {
  advancingCount: number
  rejectedCount: number
  undecidedCount: number
  disabled?: boolean
  onExport: (group: DecisionExportGroup) => void
}) {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const close = useCallback(() => setOpen(false), [])
  useDismiss(containerRef, open, close)

  const options: { group: DecisionExportGroup; label: string; count: number }[] = [
    { group: 'advancing', label: 'Advancing candidates', count: advancingCount },
    { group: 'rejected', label: 'Rejected candidates', count: rejectedCount },
    { group: 'undecided', label: 'Undecided candidates', count: undecidedCount },
  ]

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
      >
        <Download className="h-4 w-4" />
        Export CSV
        <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 z-20 mt-1.5 w-60 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lg"
        >
          {options.map((option) => (
            <button
              key={option.group}
              type="button"
              role="menuitem"
              disabled={option.count === 0}
              onClick={() => {
                onExport(option.group)
                close()
              }}
              className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-400 disabled:hover:bg-transparent cursor-pointer"
            >
              <span>{option.label}</span>
              <span className="tabular rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                {option.count}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
