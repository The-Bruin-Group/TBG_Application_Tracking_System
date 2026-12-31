import type { ReactNode } from 'react'

/** Switches what is shown below it, in place. Slides sideways when it doesn't fit. */
export function Tabs<Id extends string>({
  label,
  tabs,
  value,
  onChange,
}: {
  /** What the tabs are, for screen readers. */
  label: string
  tabs: { id: Id; label: ReactNode }[]
  value: Id
  onChange: (id: Id) => void
}) {
  return (
    <div role="tablist" aria-label={label} className="flex gap-1 overflow-x-auto border-b border-slate-300">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={tab.id === value}
          onClick={() => onChange(tab.id)}
          className={`h-11 shrink-0 cursor-pointer border-b-[3px] px-3.5 text-sm font-medium ${
            tab.id === value ? 'border-selected text-slate-900' : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          {tab.label}
        </button>
      ))}
    </div>
  )
}
