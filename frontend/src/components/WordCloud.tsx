import type { WordFrequency } from '../lib/wordCloud'

interface WordCloudProps {
  words: WordFrequency[]
  selectedWord: string | null
  onSelectWord: (word: string | null) => void
  className?: string
}

export function WordCloud({
  words,
  selectedWord,
  onSelectWord,
  className = '',
}: WordCloudProps) {
  if (words.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/50 p-6 text-center">
        <p className="text-xs text-slate-400 italic">
          No descriptive keywords detected in member notes yet.
        </p>
      </div>
    )
  }

  return (
    <div className={`space-y-2.5 ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
          Member Notes Keyword Cloud
        </div>
        {selectedWord && (
          <button
            onClick={() => onSelectWord(null)}
            className="text-[11px] font-medium text-bruin-600 hover:text-bruin-800 cursor-pointer"
          >
            Clear filter ({selectedWord}) ×
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 min-h-[100px]">
        {words.map((item) => {
          const isSelected = selectedWord === item.word
          let weightClasses = 'text-xs font-normal text-slate-600 bg-white border-slate-200'

          if (item.weight === 2) {
            weightClasses = 'text-xs font-medium text-slate-700 bg-white border-slate-300 shadow-2xs'
          } else if (item.weight === 3) {
            weightClasses = 'text-sm font-semibold text-bruin-800 bg-bruin-50 border-bruin-200 shadow-2xs'
          } else if (item.weight === 4) {
            weightClasses = 'text-sm font-bold text-bruin-900 bg-bruin-100/80 border-bruin-300 shadow-xs'
          } else if (item.weight >= 5) {
            weightClasses = 'text-base font-extrabold text-bruin-950 bg-bruin-200/90 border-bruin-400 shadow-sm'
          }

          return (
            <button
              key={item.word}
              type="button"
              onClick={() => onSelectWord(isSelected ? null : item.word)}
              className={`group inline-flex items-center rounded-lg border px-2.5 py-1 transition-all cursor-pointer select-none ${
                isSelected
                  ? 'bg-gold-100 text-gold-900 border-gold-400 ring-2 ring-gold-400 font-bold shadow-xs'
                  : `${weightClasses} hover:border-bruin-400 hover:shadow-xs`
              }`}
              title={`Used ${item.count} time${item.count === 1 ? '' : 's'} across notes. Click to filter notes.`}
            >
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
      <p className="text-[11px] text-slate-400 text-center">
        Keywords weighted by frequency across submitted member feedback. Click any word to filter quotes below.
      </p>
    </div>
  )
}
