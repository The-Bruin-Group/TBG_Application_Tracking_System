import { useState } from 'react'
import type { Keywords } from '../lib/useKeywords'
import type { SentimentLabel, WordFrequency } from '../lib/wordCloud'

interface WordCloudProps {
  words: Keywords
  selectedWord: WordFrequency | null
  onSelectWord: (word: WordFrequency | null) => void
  className?: string
}

/**
 * Tone cue: a colored bubble outline plus a shape-distinct glyph (not color
 * alone, so it stays colorblind-safe).
 */
const TONE: Record<
  SentimentLabel,
  { glyph: string; cls: string; border: string; label: string } | null
> = {
  positive: { glyph: '+', cls: 'text-emerald-600', border: 'border-emerald-500', label: 'positive tone' },
  negative: { glyph: '−', cls: 'text-rose-600', border: 'border-rose-500', label: 'negative tone' },
  mixed: { glyph: '±', cls: 'text-amber-600', border: 'border-amber-500', label: 'divisive tone (praised and criticized)' },
  neutral: null,
}

export function WordCloud({
  words,
  selectedWord,
  onSelectWord,
  className = '',
}: WordCloudProps) {
  const [showTone, setShowTone] = useState(true)

  if (typeof words === 'string' || words.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/50 p-6 text-center">
        <p className="text-xs text-slate-400 italic">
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
    <div className={`space-y-2.5 ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
          Keywords from member notes
        </div>
        <div className="flex items-center gap-3">
          {hasTone && (
            <button
              onClick={() => setShowTone((v) => !v)}
              className="text-[11px] font-medium text-slate-500 hover:text-slate-700 cursor-pointer"
              aria-pressed={showTone}
              title="Toggle the automated tone hint on keywords"
            >
              Tone {showTone ? '●' : '○'}
            </button>
          )}
          {selectedWord && (
            <button
              onClick={() => onSelectWord(null)}
              className="text-[11px] font-medium text-bruin-600 hover:text-bruin-800 cursor-pointer"
            >
              Clear highlight ({selectedWord.word}) ×
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 min-h-[100px]">
        {words.map((item) => {
          const isSelected = selectedWord?.key === item.key
          let weightClasses = 'text-xs font-normal text-slate-600 bg-white'
          let weightBorder = 'border-slate-200'

          if (item.weight === 2) {
            weightClasses = 'text-xs font-medium text-slate-700 bg-white shadow-2xs'
            weightBorder = 'border-slate-300'
          } else if (item.weight === 3) {
            weightClasses = 'text-sm font-semibold text-bruin-800 bg-bruin-50 shadow-2xs'
            weightBorder = 'border-bruin-200'
          } else if (item.weight === 4) {
            weightClasses = 'text-sm font-bold text-bruin-900 bg-bruin-100/80 shadow-xs'
            weightBorder = 'border-bruin-300'
          } else if (item.weight >= 5) {
            weightClasses = 'text-base font-extrabold text-bruin-950 bg-bruin-200/90 shadow-sm'
            weightBorder = 'border-bruin-400'
          }

          const tone = showTone ? TONE[item.sentimentLabel] : null
          const toneNote = tone ? ` ${tone.label}.` : ''
          // Sentiment colors the outline; fall back to the weight border when neutral.
          const borderClass = tone ? tone.border : weightBorder
          const hoverClass = tone ? 'hover:shadow-xs' : 'hover:border-bruin-400 hover:shadow-xs'

          return (
            <button
              key={item.key}
              type="button"
              onClick={() => onSelectWord(isSelected ? null : item)}
              className={`group inline-flex items-center rounded-lg border px-2.5 py-1 transition-all cursor-pointer select-none ${
                isSelected
                  ? 'bg-gold-100 text-gold-900 border-gold-400 ring-2 ring-gold-400 font-bold shadow-xs'
                  : `${weightClasses} ${borderClass} ${hoverClass}`
              }`}
              title={`Used ${item.count} time${item.count === 1 ? '' : 's'} across notes.${toneNote} Click to filter notes.`}
            >
              {tone && (
                <span
                  aria-label={tone.label}
                  className={`mr-1 text-[10px] font-bold leading-none ${
                    isSelected ? 'text-gold-700' : tone.cls
                  }`}
                >
                  {tone.glyph}
                </span>
              )}
              <span>{item.word}</span>
              <span
                className={`ml-1.5 tabular text-[10px] font-mono ${
                  isSelected ? 'text-gold-700' : 'text-slate-400 group-hover:text-slate-600'
                }`}
              >
                {item.count}
              </span>
            </button>
          )
        })}
      </div>

      {showTone && hasTone ? (
        <p className="text-[11px] text-slate-400 text-center">
          Click any word to highlight it in your own notes below. Everyone’s notes are on Deliberation. Sized by how often members used the word. Tone (
          <span className="text-emerald-600 font-bold">+</span> positive,{' '}
          <span className="text-rose-600 font-bold">−</span> negative,{' '}
          <span className="text-amber-600 font-bold">±</span> divisive) is generated from
          the surrounding note text, not a verdict.
        </p>
      ) : (
        <p className="text-[11px] text-slate-400 text-center">
          Click any word to highlight it in your own notes below. Everyone’s notes are on Deliberation. Sized by how often members used the word.
        </p>
      )}
    </div>
  )
}
