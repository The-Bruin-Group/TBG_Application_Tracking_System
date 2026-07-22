import type { ReactNode } from 'react'
import type { ApplicationStatus, Stage } from '../types'
import { STAGE_LABELS } from '../types'

/** Small shared primitives. Kept in one file until any of them earns its own. */

export function Card({
  children,
  className = '',
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <div
      className={`rounded-xl border border-slate-200 bg-white shadow-sm ${className}`}
    >
      {children}
    </div>
  )
}

export function SectionHeading({
  title,
  subtitle,
  action,
}: {
  title: string
  subtitle?: string
  action?: ReactNode
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">{title}</h2>
        {subtitle && <p className="mt-0.5 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {action}
    </div>
  )
}

const STAGE_STYLES: Record<Stage, string> = {
  applied: 'bg-slate-100 text-slate-700 ring-slate-200',
  coffee_chat: 'bg-amber-50 text-amber-800 ring-amber-200',
  group_interview: 'bg-violet-50 text-violet-700 ring-violet-200',
  final_interview: 'bg-bruin-50 text-bruin-700 ring-bruin-200',
  decision: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
}

export function StageBadge({ stage }: { stage: Stage }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${STAGE_STYLES[stage]}`}
    >
      {STAGE_LABELS[stage]}
    </span>
  )
}

const STATUS_STYLES: Record<ApplicationStatus, { label: string; className: string }> = {
  in_progress: { label: 'In progress', className: 'bg-slate-100 text-slate-600' },
  advanced: { label: 'Advanced', className: 'bg-bruin-100 text-bruin-700' },
  accepted: { label: 'Accepted', className: 'bg-emerald-100 text-emerald-700' },
  rejected: { label: 'Not selected', className: 'bg-rose-100 text-rose-700' },
  withdrawn: { label: 'Withdrawn', className: 'bg-slate-100 text-slate-500' },
}

export function StatusBadge({ status }: { status: ApplicationStatus }) {
  const { label, className } = STATUS_STYLES[status]
  return (
    <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ${className}`}>
      {label}
    </span>
  )
}

export function Avatar({ name, size = 'md' }: { name: string; size?: 'sm' | 'md' }) {
  const initials = name
    .split(' ')
    .map((part) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase()

  const dims = size === 'sm' ? 'h-7 w-7 text-[11px]' : 'h-9 w-9 text-xs'

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full bg-bruin-100 font-semibold text-bruin-700 ${dims}`}
      aria-hidden
    >
      {initials}
    </span>
  )
}

export function RatingStars({ value }: { value: number | null }) {
  if (value === null) {
    return <span className="text-xs text-slate-400">Not scored</span>
  }
  const rounded = Math.round(value)
  return (
    <span className="inline-flex items-center gap-0.5" title={`${value.toFixed(1)} of 5`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <span
          key={n}
          className={n <= rounded ? 'text-gold-500' : 'text-slate-200'}
          aria-hidden
        >
          ★
        </span>
      ))}
      <span className="ml-1 text-xs font-medium text-slate-600" aria-hidden>
        {value.toFixed(1)}
      </span>
      <span className="sr-only">{value.toFixed(1)} out of 5</span>
    </span>
  )
}

/** The 1–5 control used everywhere grading happens. */
export function ScoreInput({
  label,
  hint,
  value,
  onChange,
  size = 'md',
}: {
  label: string
  hint?: string
  value: number | null
  onChange: (n: number) => void
  size?: 'sm' | 'md'
}) {
  const dims = size === 'sm' ? 'h-8 w-8 text-xs' : 'h-9 w-9 text-sm'

  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-medium text-slate-700">{label}</span>
        {hint && <span className="text-xs text-slate-400">{hint}</span>}
      </div>
      <div className="mt-1.5 flex items-center gap-1" role="group" aria-label={label}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => onChange(n)}
            aria-label={`${label}: ${n} of 5`}
            aria-pressed={value === n}
            className={`rounded-lg border font-medium transition-colors ${dims} ${
              value !== null && n <= value
                ? 'border-bruin-500 bg-bruin-500 text-white'
                : 'border-slate-300 text-slate-500 hover:border-slate-400'
            }`}
          >
            {n}
          </button>
        ))}
        {value === null && (
          <span className="ml-1.5 text-xs text-slate-400">Not scored</span>
        )}
      </div>
    </div>
  )
}

/** Segmented progress bar — complete / in progress / not started. */
export function ProgressBar({
  segments,
  total,
}: {
  segments: { value: number; className: string; label: string }[]
  total: number
}) {
  if (total === 0) {
    return <div className="h-2 w-full rounded-full bg-slate-100" />
  }
  return (
    <div className="flex h-2 w-full gap-0.5 overflow-hidden rounded-full bg-slate-100">
      {segments
        .filter((s) => s.value > 0)
        .map((s) => (
          <div
            key={s.label}
            className={`h-full first:rounded-l-full last:rounded-r-full ${s.className}`}
            style={{ width: `${(s.value / total) * 100}%` }}
            title={`${s.label}: ${s.value}`}
          />
        ))}
    </div>
  )
}

export function EmptyState({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-1 px-6 py-16 text-center">
      <p className="text-sm font-medium text-slate-700">{title}</p>
      {hint && <p className="text-sm text-slate-500">{hint}</p>}
    </div>
  )
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 px-6 py-16 text-sm text-slate-500">
      <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-200 border-t-bruin-500" />
      {label}
    </div>
  )
}

/** Consistent date formatting across screens. */
export function formatDate(iso: string, opts?: Intl.DateTimeFormatOptions) {
  return new Date(iso).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...opts,
  })
}

export function formatDateTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}
