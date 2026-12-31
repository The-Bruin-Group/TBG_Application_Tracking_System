import { useCallback, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { buttonClass } from './ui'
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
    { group: 'advancing', label: 'Advancing', count: advancingCount },
    { group: 'rejected', label: 'Not selected', count: rejectedCount },
    { group: 'undecided', label: 'Undecided', count: undecidedCount },
  ]

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        className={buttonClass('ghost')}
      >
        Export CSV
        <ChevronDown className="h-4 w-4" />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute left-0 z-20 sm:right-0 sm:left-auto mt-1.5 w-60 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl bg-menu py-1 shadow-lg ring-1 ring-slate-200"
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
              className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-sm text-slate-900 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-400 disabled:hover:bg-transparent cursor-pointer"
            >
              <span>{option.label}</span>
              <span className="tabular text-slate-600">
                {option.count}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
