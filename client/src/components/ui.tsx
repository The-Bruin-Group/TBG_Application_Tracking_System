import {
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react'
import type { ApplicationStatus, Stage } from '../types'
import { roundLabel } from '../types'
import { useCycle } from '../context/CycleContext'
import { useBodyScrollLock } from '../lib/useBodyScrollLock'
import { avatarSrc } from '../lib/headshots'
import { SearchIcon } from './icons'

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
      className={`rounded-2xl bg-card ${className}`}
    >
      {children}
    </div>
  )
}

/** The page's name, one line about it, and what you can do here. One per page. */
export function SectionHeading({
  title,
  subtitle,
  action,
}: {
  title: string
  subtitle?: ReactNode
  action?: ReactNode
}) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-slate-600">{subtitle}</p>}
      </div>
      {/* Below `sm` the action may be a cluster of controls wider than the
          viewport (the compare screen's queue toggle and counter). It wraps to
          its own line there, and `shrink-0` would then hold it at full width
          and push it off the edge — so it may shrink on a phone and holds its
          size only once there is room beside the title. */}
      {action && <div className="sm:shrink-0">{action}</div>}
    </header>
  )
}

/** Button — §6. One primary per view; the rest are secondary or ghost. */
type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'dangerOutline'
type ButtonSize = 'sm' | 'md' | 'lg'

/** Off: grey but still readable, since the label says what is waiting. */
const FILLED_OFF = 'disabled:bg-slate-200 disabled:text-slate-600'
const PLAIN_OFF = 'disabled:border-slate-300 disabled:bg-transparent disabled:text-slate-500'

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: `bg-primary text-on-primary hover:bg-primary-hover ${FILLED_OFF}`,
  secondary: `bg-card text-bruin-800 border border-slate-400 hover:bg-bruin-50 ${PLAIN_OFF}`,
  ghost: `text-bruin-800 hover:bg-bruin-100/60 ${PLAIN_OFF}`,
  danger: `bg-danger-solid text-white hover:bg-danger-solid-hover ${FILLED_OFF}`,
  dangerOutline: `bg-card text-danger-fg border border-slate-400 hover:bg-danger-bg ${PLAIN_OFF}`,
}

const BUTTON_SIZES: Record<ButtonSize, string> = {
  sm: 'min-h-9 px-4 py-1.5 text-sm',
  md: 'min-h-10 px-5 py-2 text-sm',
  lg: 'min-h-12 px-6 py-2.5 text-base',
}

/** A button's look, for a link that acts like one. */
export const buttonClass = (variant: ButtonVariant = 'primary', size: ButtonSize = 'md') =>
  `inline-flex cursor-pointer items-center justify-center gap-2 rounded-full font-semibold transition-colors duration-150 disabled:cursor-not-allowed pointer-coarse:min-h-11 ${BUTTON_VARIANTS[variant]} ${BUTTON_SIZES[size]}`

/** A link in the text or in a card's corner. */
export const linkClass = 'font-medium text-bruin-800 underline underline-offset-2 hover:text-bruin-900'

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
      className={`${buttonClass(variant, size)} ${className}`}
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
const TAG = 'inline-flex items-center rounded-lg px-2.5 py-0.5 text-xs font-medium whitespace-nowrap'

export function StageBadge({ stage }: { stage: Stage }) {
  const { cycle } = useCycle()
  const isActive = cycle?.current_stage === stage
  return (
    <span
      className={`${TAG} ${isActive ? 'bg-gold-200 text-on-gold' : 'bg-bruin-100 text-bruin-800'}`}
    >
      {roundLabel(stage)}
    </span>
  )
}

const STATUS_STYLES: Record<
  ApplicationStatus,
  { label: string; className: string; strike?: boolean }
> = {
  in_progress: { label: 'In progress', className: 'bg-slate-100 text-slate-600' },
  accepted: { label: 'Accepted', className: 'bg-success-bg text-success-fg' },
  rejected: { label: 'Not selected', className: 'bg-danger-bg text-danger-fg' },
  withdrawn: {
    label: 'Withdrawn',
    className: 'bg-slate-100 text-slate-600',
    strike: true,
  },
}

/** The plain-text reading of a status, for tooltips and screen readers. */
export const statusLabel = (status: ApplicationStatus) => STATUS_STYLES[status].label

export function StatusBadge({ status }: { status: ApplicationStatus }) {
  const { label, className, strike } = STATUS_STYLES[status]
  return (
    <span
      className={`${TAG} ${className} ${strike ? 'line-through' : ''}`}
    >
      {label}
    </span>
  )
}

/**
 * Candidate/person avatar: a photo if there is one that loads, else initials.
 *
 * A candidate's `headshotUrl` must be their `headshot_thumb_url`, never the full
 * photo (lib/headshots.ts). Who may see it at all is decided by the Worker.
 */
export function Avatar({
  name,
  size = 'md',
  headshotUrl,
}: {
  name: string
  size?: 'sm' | 'md' | 'lg'
  headshotUrl?: string | null
}) {
  // The URL that failed, not just that one did: signed URLs expire, and the next one deserves a try.
  const [failed, setFailed] = useState<string | null>(null)

  const initials = name
    .split(' ')
    .map((part) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase()

  const dims = { sm: 'h-7 w-7 text-xs', md: 'h-9 w-9 text-sm', lg: 'h-16 w-16 text-xl' }[size]
  const px = { sm: 28, md: 36, lg: 64 }[size]
  const src = avatarSrc(headshotUrl)

  return (
    <span
      className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-bruin-100 font-semibold text-bruin-700 ${dims}`}
      aria-hidden
    >
      {src && src !== failed ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          // Intrinsic size, so the browser reserves the circle before the
          // bytes land and never reflows the row around a decoded photo.
          width={px}
          height={px}
          onError={() => setFailed(src)}
          className="h-full w-full object-cover"
        />
      ) : (
        initials
      )}
    </span>
  )
}

/** A small label: what state something is in. */
export function Tag({ tone = 'neutral', children }: { tone?: 'neutral' | 'good' | 'warn' | 'bad' | 'now' | 'info'; children: ReactNode }) {
  const tones = {
    neutral: 'bg-slate-100 text-slate-600',
    good: 'bg-success-bg text-success-fg',
    warn: 'bg-warning-bg text-warning-fg',
    bad: 'bg-danger-bg text-danger-fg',
    now: 'bg-gold-200 text-on-gold',
    info: 'bg-bruin-100 text-bruin-800',
  }
  return <span className={`${TAG} ${tones[tone]}`}>{children}</span>
}

/** A filter you turn on and off. */
export function Chip({ on, onClick, title, children }: { on: boolean; onClick: () => void; title?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      title={title}
      className={`h-11 shrink-0 cursor-pointer rounded-lg border px-3.5 text-sm font-medium whitespace-nowrap md:h-[34px] ${
        on ? 'border-bruin-100 bg-bruin-100 text-bruin-800' : 'border-slate-400 text-slate-700 hover:bg-card'
      }`}
    >
      {on && <span aria-hidden>✓ </span>}
      {children}
    </button>
  )
}

export function SearchBox({
  label,
  value,
  onChange,
  placeholder,
  outlined = false,
  className = '',
}: {
  /** What it searches, for screen readers. */
  label: string
  value: string
  onChange: (value: string) => void
  placeholder: string
  /** On a card or panel, which has nothing behind the box to set it apart. */
  outlined?: boolean
  className?: string
}) {
  return (
    <label
      className={`flex h-11 w-full items-center gap-2.5 rounded-full px-4 text-slate-500 ${outlined ? 'border border-slate-300 bg-field' : 'bg-card shadow-sm'} focus-within:ring-2 focus-within:ring-bruin-500 md:max-w-[30rem] ${className}`}
    >
      <SearchIcon />
      <input
        type="search"
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="min-w-0 flex-1 bg-transparent text-base text-slate-900 outline-none focus-visible:shadow-none md:text-sm"
      />
    </label>
  )
}

/** How much of something is done. The number is always written beside it too. */
export function Meter({ value, total, label }: { value: number; total: number; label: string }) {
  const pct = total > 0 ? Math.min(100, Math.round((value / total) * 100)) : 0
  return (
    <div role="img" aria-label={label} className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
      <div className="h-full rounded-full bg-bruin-500 transition-[width] duration-300" style={{ width: `${pct}%` }} />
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
      {icon && <div className="text-slate-500 mb-2">{icon}</div>}
      <p className="text-sm font-medium text-slate-700">{title}</p>
      {hint && <p className="text-sm text-slate-500 max-w-md">{hint}</p>}
      {cta && <div className="mt-4">{cta}</div>}
    </div>
  )
}

/** A load that failed. Shown instead of an empty state, which would say there is nothing there. */
export function LoadError({
  title,
  hint = 'Check your connection and try again.',
  action = 'Retry',
  onRetry,
}: {
  title: string
  hint?: string
  action?: string
  onRetry: () => void
}) {
  return (
    <div role="alert">
      <EmptyState
        title={title}
        hint={hint}
        cta={<Button variant="secondary" onClick={onRetry}>{action}</Button>}
      />
    </div>
  )
}

/** Part of the screen didn't load, and the rest still works. */
export function LoadWarning({ children, onRetry }: { children: React.ReactNode; onRetry: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/30 bg-warning-bg px-4 py-3 text-sm text-warning-fg"
    >
      <span>{children}</span>
      <Button variant="secondary" size="sm" onClick={onRetry}>Retry</Button>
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

/**
 * Decides what a typed draft becomes when the field commits (blur or Enter).
 *
 * Split out from the component because it is the only part of a number input
 * that carries a real product decision, and it is the part every hand-rolled
 * numeric field in this app got wrong: they clamped inside `onChange`, so
 * `Number('')` was `0`, which clamped to `min` on the keystroke that cleared
 * the box. Selecting-all and typing `30` gave you `3` and then `30`; typing
 * `15` into a field with `min={2}` gave you `1` → `2` → `25`. The spinner
 * arrows were the only reliable way in, which is why removing them requires
 * fixing this first.
 *
 * @param draft   Exactly what is in the box, untouched — may be '', '-', '4.',
 *                or anything else a partially-typed number looks like.
 * @param current The last committed value, to fall back to.
 * @param min     Lower bound, or undefined if unbounded.
 * @param max     Upper bound, or undefined if unbounded.
 * @returns The number to commit.
 */
function commitDraft(
  draft: string,
  current: number,
  min?: number,
  max?: number,
): number {
  const parsed = Number(draft.trim())

  // Anything that isn't a finite number keeps the last good value. This covers
  // '', '-', '4.' and 'abc' in one branch, and it is the forgiving choice on
  // purpose: clearing a box is how people start retyping, and a stray Delete
  // on the way out should not silently rewrite a cycle's target class size.
  // `Number('')` is 0, not NaN, so the empty check has to come first.
  if (draft.trim() === '' || !Number.isFinite(parsed)) return current

  // Every caller is a count of people or comparisons; none of them mean
  // anything fractional. Round rather than floor so 4.6 commits as 5, which is
  // what someone pasting a computed average expects.
  const rounded = Math.round(parsed)

  // Clamp rather than reject. The binding case is the number of groups, where
  // `max` depends on who is left to group: typing 50 when 11 is the most means
  // 'as many as possible', and reverting to the old value there reads as the
  // field being broken. The
  // committed value is written back into the box by the caller, so the clamp is
  // visible immediately rather than silent.
  const lower = min !== undefined ? Math.max(rounded, min) : rounded
  return max !== undefined ? Math.min(lower, max) : lower
}

/**
 * A number input that can actually be typed into.
 *
 * The draft string lives here and is never clamped mid-keystroke; the parent's
 * `value` only moves when the field commits. That is the whole point — see
 * `commitDraft` above for why.
 *
 * `min`/`max` are still forwarded to the DOM so the browser keeps them for
 * validation and assistive tech, but they are enforced by `commitDraft`, not
 * by the attribute. The spinner arrows are suppressed app-wide in index.css.
 */
export function NumberField({
  value,
  onChange,
  min,
  max,
  disabled,
  className = '',
  ...rest
}: {
  value: number
  onChange: (next: number) => void
  min?: number
  max?: number
  disabled?: boolean
  className?: string
} & Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'value' | 'onChange' | 'min' | 'max' | 'disabled' | 'className' | 'type'
>) {
  const [draft, setDraft] = useState(String(value))
  const focused = useRef(false)

  // While the user is typing, the draft is the source of truth and an incoming
  // `value` must not stomp it. Outside of that, the parent wins — a reset, a
  // fetch, or a sibling control changing the value all need to show through.
  useEffect(() => {
    if (!focused.current) setDraft(String(value))
  }, [value])

  const commit = () => {
    const next = commitDraft(draft, value, min, max)
    setDraft(String(next))
    if (next !== value) onChange(next)
  }

  return (
    <input
      {...rest}
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      disabled={disabled}
      value={draft}
      onFocus={(e) => {
        focused.current = true
        e.currentTarget.select()
      }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        focused.current = false
        commit()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.currentTarget.blur()
        } else if (e.key === 'Escape') {
          setDraft(String(value))
          e.currentTarget.blur()
        }
      }}
      className={className}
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

/** Every open dialog, the top one last. Only that one answers the keyboard. */
const openDialogs: object[] = []

/**
 * What every modal owes the keyboard: focus moves in and later goes back, Tab
 * stays inside, Escape closes, and the page behind doesn't scroll. Put the
 * returned ref on the panel.
 */
function useDialog(onClose: () => void) {
  const panelRef = useRef<HTMLDivElement>(null)
  // Read while rendering: by the time an effect runs, an autoFocus field inside
  // the panel already has the focus.
  const [opener] = useState(() => (typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null)))
  useBodyScrollLock(true)

  useEffect(() => {
    openDialogs.push(panelRef)
    return () => void openDialogs.splice(openDialogs.indexOf(panelRef), 1)
  }, [])

  // Send focus into the panel on open and put it back where it came from on
  // close, so dismissing a drawer returns the keyboard to the control that
  // opened it rather than the top of the document.
  useEffect(() => {
    const panel = panelRef.current
    if (!panel?.contains(document.activeElement)) {
      const first = panel?.querySelector<HTMLElement>(FOCUSABLE)
      ;(first ?? panel)?.focus()
    }
    return () => opener?.focus?.()
  }, [opener])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (openDialogs.at(-1) !== panelRef) return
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

  return panelRef
}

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
  const panelRef = useDialog(onClose)

  return (
    <div
      className={`fixed inset-0 z-50 flex ${
        side === 'bottom' ? 'items-end' : side === 'left' ? 'justify-start' : 'justify-end'
      }`}
    >
      <button
        type="button"
        className="absolute inset-0 bg-black/40 backdrop-blur-xs"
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
        className={`relative flex w-full flex-col bg-card shadow-2xl outline-none ${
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

/**
 * A centred dialog, sized and padded by `className`. Mounting it opens it;
 * unmount to close. Clicking outside does nothing unless `closeOnBackdrop`,
 * because most of these hold things people have typed or are about to confirm.
 */
export function Dialog({
  label,
  onClose,
  closeOnBackdrop = false,
  className = 'max-w-md p-6',
  children,
}: {
  /** Accessible name for the dialog: its heading. */
  label: string
  onClose: () => void
  closeOnBackdrop?: boolean
  className?: string
  children: ReactNode
}) {
  const panelRef = useDialog(onClose)
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs"
      onClick={(e) => closeOnBackdrop && e.target === e.currentTarget && onClose()}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className={`relative w-full rounded-2xl bg-card shadow-xl outline-none ${className}`}
      >
        {children}
      </div>
    </div>
  )
}

/** A small dialog with a title: a question, or a short form. */
export function Modal({
  title,
  onClose,
  tone = 'default',
  children,
}: {
  title: string
  onClose: () => void
  tone?: 'default' | 'danger'
  children: ReactNode
}) {
  const danger = tone === 'danger'
  return (
    <Dialog
      label={title}
      onClose={onClose}
      className={`max-h-full max-w-md space-y-4 overflow-y-auto border p-6 ${danger ? 'border-danger/30' : 'border-slate-200'}`}
    >
      <h3 className={`text-base font-semibold ${danger ? 'text-danger-fg' : 'text-slate-900'}`}>{title}</h3>
      {children}
    </Dialog>
  )
}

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

/** A deadline, with the weekday and time zone so nobody has to guess either. */
export function formatDeadline(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  })
}

export function getVoteButtonClasses(isSelected: boolean) {
  if (!isSelected) {
    return 'border-slate-300 bg-card text-slate-600 hover:border-slate-400 hover:bg-slate-50'
  }
  return 'border-selected bg-selected text-white'
}
