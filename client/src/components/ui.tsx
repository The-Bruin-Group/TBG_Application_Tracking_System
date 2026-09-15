import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import type { ApplicationStatus, Stage } from '../types'
import { STAGE_LABELS } from '../types'
import { useCycle } from '../context/CycleContext'
import { useBodyScrollLock } from '../lib/useBodyScrollLock'
import { headshotThumbUrl } from '../lib/headshots'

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
      className={`rounded-2xl border border-slate-200/80 bg-white shadow-sm ${className}`}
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
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
          {title}
        </h2>
        {subtitle && <p className="mt-1 text-xs text-slate-500">{subtitle}</p>}
      </div>
      {/* Below `sm` the action may be a cluster of controls wider than the
          viewport (the compare screen's queue toggle and counter). It wraps to
          its own line there, and `shrink-0` would then hold it at full width
          and push it off the edge — so it may shrink on a phone and holds its
          size only once there is room beside the title. */}
      {action && <div className="sm:shrink-0">{action}</div>}
    </div>
  )
}

/**
 * Button — §6. One primary per view. Gold is the single advancement action
 * (e.g. "Advance to the next round"); never a default button.
 */
type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'gold' | 'danger'
type ButtonSize = 'sm' | 'md' | 'lg'

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-bruin-800 text-white hover:bg-bruin-900 active:bg-bruin-950 shadow-sm',
  secondary:
    'bg-white text-slate-700 border border-slate-300 hover:bg-slate-50 hover:border-slate-400 shadow-sm',
  ghost: 'text-bruin-800 hover:bg-bruin-100/60',
  gold: 'bg-gold-500 text-bruin-950 font-bold hover:bg-gold-600 shadow-sm',
  danger: 'bg-danger text-white hover:bg-danger-fg shadow-sm',
}

const BUTTON_SIZES: Record<ButtonSize, string> = {
  sm: 'px-3 py-1.5 text-xs rounded-lg',
  md: 'px-4 py-2 text-xs font-semibold rounded-lg',
  lg: 'px-5 py-2.5 text-sm font-semibold rounded-xl',
}

export function Button({
  variant = 'primary',
  size = 'md',
  className = '',
  children,
  ...rest
}: {
  variant?: ButtonVariant
  size?: ButtonSize
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      className={`inline-flex items-center justify-center gap-2 font-semibold transition-all duration-150 disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer ${BUTTON_VARIANTS[variant]} ${BUTTON_SIZES[size]} ${className}`}
      {...rest}
    >
      {children}
    </button>
  )
}

/**
 * Stage colors follow the status model (§7), with one rule the club chose:
 * gold marks *only* the stage the cycle is currently on, so gold appears in
 * exactly one place at a time. Every other stage reads in blue or neutral.
 */
const STAGE_STYLES: Record<Stage, string> = {
  application: 'bg-slate-100 text-slate-600 border-slate-200',
  coffee_chat: 'bg-bruin-50 text-bruin-700 border-bruin-200',
  group_showcase: 'bg-bruin-50 text-bruin-700 border-bruin-200',
  final_round: 'bg-bruin-50 text-bruin-700 border-bruin-200',
  decision: 'bg-bruin-50 text-bruin-700 border-bruin-200',
}

const STAGE_ACTIVE = 'bg-gold-100 text-gold-700 border-gold-300'

export function StageBadge({ stage }: { stage: Stage }) {
  const { cycle } = useCycle()
  const isActive = cycle?.current_stage === stage
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
        isActive ? STAGE_ACTIVE : STAGE_STYLES[stage]
      }`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden />
      {STAGE_LABELS[stage]}
    </span>
  )
}

const STATUS_STYLES: Record<
  ApplicationStatus,
  { label: string; className: string; strike?: boolean }
> = {
  in_progress: { label: 'In progress', className: 'bg-slate-100 text-slate-600 border-slate-200' },
  advanced: { label: 'Advanced', className: 'bg-bruin-50 text-bruin-700 border-bruin-200' },
  accepted: { label: 'Accepted', className: 'bg-success-bg text-success-fg border-success/30' },
  rejected: { label: 'Not selected', className: 'bg-danger-bg text-danger-fg border-danger/30' },
  withdrawn: {
    label: 'Withdrawn',
    className: 'bg-slate-100 text-slate-500 border-slate-200',
    strike: true,
  },
}

export function StatusBadge({ status }: { status: ApplicationStatus }) {
  const { label, className, strike } = STATUS_STYLES[status]
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${className} ${
        strike ? 'line-through' : ''
      }`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden />
      {label}
    </span>
  )
}

/**
 * Candidate/person avatar. Shows initials by default; when `headshotUrl` is
 * provided it renders a small thumbnail sized to the avatar (never the full
 * image — see headshotThumbUrl) and falls back to initials if the image is
 * missing or fails to load. Headshots are gated by the caller: they appear on
 * the admin Rankings page and, for candidates, once the round reaches
 * coffee_chat — never in the name-blind reviewer flows.
 */
export function Avatar({
  name,
  size = 'md',
  headshotUrl,
}: {
  name: string
  size?: 'sm' | 'md'
  headshotUrl?: string | null
}) {
  const [imgFailed, setImgFailed] = useState(false)

  const initials = name
    .split(' ')
    .map((part) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase()

  const dims = size === 'sm' ? 'h-7 w-7 text-[11px]' : 'h-9 w-9 text-xs'
  const thumb = headshotUrl ? headshotThumbUrl(headshotUrl, size === 'sm' ? 64 : 96) : null

  return (
    <span
      className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-bruin-100 font-semibold text-bruin-700 ${dims}`}
      aria-hidden
    >
      {thumb && !imgFailed ? (
        <img
          src={thumb}
          alt=""
          loading="lazy"
          onError={() => setImgFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        initials
      )}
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
      <span className="ml-1 text-xs font-medium text-slate-600 tabular" aria-hidden>
        {value.toFixed(1)}
      </span>
      <span className="sr-only">{value.toFixed(1)} out of 5</span>
    </span>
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

export function EmptyState({ 
  title, 
  hint,
  icon,
  cta
}: { 
  title: string; 
  hint?: string;
  icon?: React.ReactNode;
  cta?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center">
      {icon && <div className="text-slate-400 mb-2">{icon}</div>}
      <p className="text-sm font-medium text-slate-700">{title}</p>
      {hint && <p className="text-sm text-slate-500 max-w-md">{hint}</p>}
      {cta && <div className="mt-4">{cta}</div>}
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

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      className={`animate-pulse rounded bg-slate-200/60 ${className}`}
      aria-hidden="true"
    />
  )
}

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

/**
 * A slide-over panel. Mounting it opens it; unmount to close.
 *
 * Every overlay in the app used to hand-roll this — a `fixed inset-0` flex row,
 * a full-bleed backdrop button, and whatever subset of the modal contract the
 * author remembered. They disagreed on z-index, only one of them closed on
 * Escape, none of them trapped focus, and all of them let the page scroll away
 * underneath on touch.
 *
 * `className` sizes the panel (the callers differ: max-w-sm through max-w-xl);
 * everything else is fixed, because the parts that varied were the parts that
 * were wrong.
 *
 * `side="bottom"` is a phone bottom sheet: full width, content-height up to 80%
 * of the screen, and padded clear of the iPhone home indicator.
 */
export function Drawer({
  side = 'right',
  label,
  onClose,
  className = 'max-w-md',
  children,
}: {
  side?: 'left' | 'right' | 'bottom'
  /** Accessible name for the dialog. */
  label: string
  onClose: () => void
  className?: string
  children: ReactNode
}) {
  const panelRef = useRef<HTMLDivElement>(null)
  useBodyScrollLock(true)

  // Send focus into the panel on open and put it back where it came from on
  // close, so dismissing a drawer returns the keyboard to the control that
  // opened it rather than the top of the document.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const panel = panelRef.current
    const first = panel?.querySelector<HTMLElement>(FOCUSABLE)
    ;(first ?? panel)?.focus()
    return () => previous?.focus?.()
  }, [])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onClose()
        return
      }
      if (event.key !== 'Tab') return

      // Tab cycles within the panel. Without this the next stop is the page
      // behind the drawer, which is inert but still focusable.
      const panel = panelRef.current
      if (!panel) return
      const stops = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.offsetParent !== null || el === document.activeElement,
      )
      if (stops.length === 0) return

      const first = stops[0]
      const last = stops[stops.length - 1]
      const active = document.activeElement

      if (event.shiftKey && (active === first || active === panel)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return (
    <div
      className={`fixed inset-0 z-50 flex ${
        side === 'bottom' ? 'items-end' : side === 'left' ? 'justify-start' : 'justify-end'
      }`}
    >
      <button
        type="button"
        className="absolute inset-0 bg-slate-900/40 backdrop-blur-xs"
        onClick={onClose}
        aria-label={`Close ${label}`}
        tabIndex={-1}
      />

      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className={`relative flex w-full flex-col bg-white shadow-2xl outline-none ${
          side === 'bottom'
            ? 'max-h-[80vh] rounded-t-2xl pb-[env(safe-area-inset-bottom)]'
            : 'h-full'
        } ${className}`}
      >
        {children}
      </div>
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

export function getVoteButtonClasses(score: number, isSelected: boolean) {
  if (!isSelected) {
    return 'border-slate-300 bg-white text-slate-600 hover:border-slate-400 hover:bg-slate-50'
  }
  switch (score) {
    case 5: return 'border-emerald-600 bg-emerald-600 text-white shadow-sm ring-2 ring-emerald-600/20'
    case 4: return 'border-lime-600 bg-lime-600 text-white shadow-sm ring-2 ring-lime-600/20'
    case 3: return 'border-amber-500 bg-amber-500 text-white shadow-sm ring-2 ring-amber-500/20'
    case 2: return 'border-orange-500 bg-orange-500 text-white shadow-sm ring-2 ring-orange-500/20'
    case 1: return 'border-rose-600 bg-rose-600 text-white shadow-sm ring-2 ring-rose-600/20'
    default: return 'border-bruin-800 bg-bruin-800 text-white shadow-sm ring-2 ring-bruin-800/20'
  }
}
