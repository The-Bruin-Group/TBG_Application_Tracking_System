import { useId, useRef, type KeyboardEvent } from 'react'
import type { RubricBand } from '../../types'

/** Green for a 5 down to red for a 1, the same wherever a score is given or explained. */
const BAND_FILL: Record<number, string> = {
  5: 'bg-score-5 text-white',
  4: 'bg-score-4 text-on-gold',
  3: 'bg-score-3 text-on-gold',
  2: 'bg-score-2 text-on-gold',
  1: 'bg-score-1 text-white',
}
export const bandFill = (score: number) => BAND_FILL[score] ?? 'bg-selected text-white'

/** A score's number on its color, in a list of what each score means. */
export function BandChip({ score }: { score: number }) {
  return (
    <span className={`tabular flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-sm font-semibold ${bandFill(score)}`}>
      {score}
    </span>
  )
}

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
        <span id={labelId} className="text-sm font-medium text-slate-800">
          {label}
        </span>
        <span className="min-w-0 flex-1 truncate text-right text-xs font-medium text-slate-700">
          {chosen ? chosen.title : 'Not scored'}
        </span>
        {chosen && onClear && !disabled && (
          <button
            type="button"
            onClick={onClear}
            className="shrink-0 text-xs font-medium text-slate-600 hover:text-danger-fg"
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
              className={`tabular h-12 rounded-lg border text-base font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                checked
                  ? `border-transparent ${bandFill(band.score)}`
                  : 'border-slate-400 bg-card text-slate-900 hover:bg-bruin-50'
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

/** What each score means, shown once beside (or over) a group's score cards. */
export function RubricScale({ bands }: { bands: RubricBand[] }) {
  const scale = [...bands].sort((a, b) => b.score - a.score)
  return (
    <ol className="divide-y divide-slate-100">
      {scale.map((band) => (
        <li key={band.score} className="flex gap-3 py-3.5">
          <BandChip score={band.score} />
          <span className="min-w-0 self-center text-sm text-slate-700">
            {band.title}
            {band.detail && <span className="mt-0.5 block text-slate-600">{band.detail}</span>}
          </span>
        </li>
      ))}
    </ol>
  )
}
