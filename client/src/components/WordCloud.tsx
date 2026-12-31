import { useState } from 'react'
import { Chip, linkClass } from './ui'
import type { Keywords } from '../lib/useKeywords'
import type { SentimentLabel, WordFrequency } from '../lib/wordCloud'

interface WordCloudProps {
  title: string
  /** What picking a word does here. */
  hint: string
  words: Keywords
  selectedWord: WordFrequency | null
  onSelectWord: (word: WordFrequency | null) => void
  className?: string
}

/**
 * Tone cue: a different sign for each, never color alone.
 */
const TONE: Record<
  SentimentLabel,
  { glyph: string; cls: string; label: string } | null
> = {
  positive: { glyph: '+', cls: 'text-success-fg', label: 'praise' },
  negative: { glyph: '−', cls: 'text-danger-fg', label: 'criticism' },
  mixed: { glyph: '±', cls: 'text-warning-fg', label: 'both praise and criticism' },
  neutral: null,
}

export function WordCloud({
  title,
  hint,
  words,
  selectedWord,
  onSelectWord,
  className = '',
}: WordCloudProps) {
  const [showTone, setShowTone] = useState(true)
  const heading = <h3 className="text-base font-semibold text-slate-900">{title}</h3>

  if (typeof words === 'string' || words.length === 0) {
    return (
      <div className={className}>
        {heading}
        <p className="mt-1 text-sm text-slate-600">
          {words === 'loading'
            ? 'Loading keywords…'
            : words === 'failed'
              ? 'Keywords couldn’t load. Refresh the page to try again.'
              : 'Keywords will appear here once members add notes.'}
        </p>
      </div>
    )
  }

  const hasTone = words.some((w) => w.sentimentLabel !== 'neutral')

  return (
    <div className={className}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {heading}
        {hasTone && (
          <button
            type="button"
            onClick={() => setShowTone((v) => !v)}
            className={`text-sm ${linkClass}`}
            title="Whether the words around each keyword read as praise or criticism"
          >
            {showTone ? 'Hide tone' : 'Show tone'}
          </button>
        )}
      </div>
      <p className="text-sm text-slate-600">{hint}</p>

      <div className="mt-3 flex flex-wrap gap-2">
        {words.map((item) => {
          const on = selectedWord?.key === item.key
          const tone = showTone ? TONE[item.sentimentLabel] : null
          return (
            <Chip
              key={item.key}
              on={on}
              onClick={() => onSelectWord(on ? null : item)}
              title={`Used ${item.count} time${item.count === 1 ? '' : 's'}.${tone ? ` ${tone.label}.` : ''}`}
            >
              {tone && (
                <span role="img" aria-label={tone.label} className={`mr-1 font-semibold ${tone.cls}`}>
                  {tone.glyph}
                </span>
              )}
              {item.word} <span className="tabular text-slate-600">{item.count}</span>
            </Chip>
          )
        })}
      </div>

      {showTone && hasTone && (
        <p className="mt-3 text-sm text-slate-600">
          <span className="font-semibold text-success-fg">+</span> praise, <span className="font-semibold text-danger-fg">−</span>{' '}
          criticism, <span className="font-semibold text-warning-fg">±</span> both. Worked out by the computer from the words
          around it, so read the note before relying on it.
        </p>
      )}
    </div>
  )
}
