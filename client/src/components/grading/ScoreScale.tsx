import { useId, useRef, type KeyboardEvent } from 'react'
import type { RubricBand } from '../../types'

/** The fill a chosen score takes, shared by every grading surface. */
export const BAND_SELECTED: Record<number, string> = {
  5: 'bg-emerald-600 text-white',
  4: 'bg-lime-600 text-white',
  3: 'bg-amber-500 text-white',
  2: 'bg-orange-500 text-white',
  1: 'bg-rose-600 text-white',
}
export const bandSelected = (score: number) => BAND_SELECTED[score] ?? 'bg-bruin-800 text-white'

/**
 * A compact 1–5 picker for grading several candidates on one screen, where the
 * full rubric can only be shown once. The chosen level's title is read out
 * beside the label; hovering a number gives its title too.
 *
 * A radio group: one tab stop, arrow keys move and choose.
 */
export function ScoreScale({
  label,
  bands,
  value,
  onChange,
  onClear,
  disabled,
}: {
  label: string
  bands: RubricBand[]
  value: number | null
  onChange: (score: number) => void
  /** Offered when a score is set. Omit to keep a score from being cleared. */
  onClear?: () => void
  disabled?: boolean
}) {
  const labelId = useId()
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const scale = [...bands].sort((a, b) => a.score - b.score)
  const chosen = scale.find((b) => b.score === value) ?? null

  function onKeyDown(event: KeyboardEvent, index: number) {
    const delta =
      event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -1
      : 0
    if (!delta) return
    event.preventDefault()
    const next = Math.min(scale.length - 1, Math.max(0, index + delta))
    onChange(scale[next].score)
    buttons.current[next]?.focus()
  }

  return (
    <div>
      <div className="flex items-baseline gap-2">
        <span id={labelId} className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          {label}
        </span>
        <span className="min-w-0 flex-1 truncate text-right text-xs font-medium text-slate-700">
          {chosen ? chosen.title : 'Not scored'}
        </span>
        {chosen && onClear && !disabled && (
          <button
            type="button"
            onClick={onClear}
            className="shrink-0 text-xs font-medium text-slate-400 hover:text-danger"
          >
            Clear
          </button>
        )}
      </div>
      <div
        role="radiogroup"
        aria-labelledby={labelId}
        className="mt-1.5 grid gap-1.5"
        style={{ gridTemplateColumns: `repeat(${scale.length}, minmax(0, 1fr))` }}
      >
        {scale.map((band, index) => {
          const checked = band.score === value
          // One tab stop: the chosen score, or the first when none is.
          const tabbable = checked || (value === null && index === 0)
          return (
            <button
              key={band.score}
              ref={(el) => {
                buttons.current[index] = el
              }}
              type="button"
              role="radio"
              aria-checked={checked}
              aria-label={`${band.score} — ${band.title}`}
              title={band.title}
              tabIndex={tabbable ? 0 : -1}
              disabled={disabled}
              onClick={() => onChange(band.score)}
              onKeyDown={(e) => onKeyDown(e, index)}
              className={`tabular h-11 rounded-lg border text-sm font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                checked
                  ? `border-transparent ${bandSelected(band.score)}`
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              {band.score}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** The round's rubric, shown once beside (or over) a group's score cards. */
export function RubricReference({ title, bands }: { title: string; bands: RubricBand[] }) {
  const scale = [...bands].sort((a, b) => b.score - a.score)
  return (
    <div>
      <h3 className="border-b border-slate-200 px-4 py-3 text-sm font-semibold text-slate-900">{title}</h3>
      <ol className="divide-y divide-slate-100">
        {scale.map((band) => (
          <li key={band.score} className="flex gap-3 px-4 py-3">
            <span
              className={`tabular mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-xs font-bold ${bandSelected(band.score)}`}
            >
              {band.score}
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-slate-900">{band.title}</span>
              {band.detail && (
                <span className="mt-0.5 block text-xs leading-relaxed text-slate-500">{band.detail}</span>
              )}
            </span>
          </li>
        ))}
      </ol>
    </div>
  )
}
