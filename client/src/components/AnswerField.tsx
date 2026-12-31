import type { Question } from '../api/applications'
import { DATE_MAX, DATE_MIN, SHORT_TEXT_MAX, selectedOptions, toggleOption } from '../lib/applicationForm'
import { countWords } from '../lib/wordCount'
import { inputClass, labelClass } from './formClasses'
import { FieldProblem, markInvalid } from './application/FieldProblem'

/** One application question, drawn as the type the admin chose. */
export function AnswerField({
  question: q,
  answer,
  onChange,
  problem,
  rows = 6,
}: {
  question: Question
  answer: string
  onChange: (answer: string) => void
  /** What is wrong with this answer. */
  problem?: string
  rows?: number
}) {
  const id = `question-${q.id}`
  const words = countWords(answer)
  const isOver = q.type === 'text' && !!q.word_limit && words > q.word_limit
  const isGroup = q.type === 'multiple_choice' || q.type === 'checkbox'

  const invalid = markInvalid(q.key, problem)

  const title = (
    <>
      {q.prompt}
      {!q.is_required && ' (optional)'}
    </>
  )

  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-3">
        {/* A group of options is named by aria-labelledby; a label can only
            point at one control. */}
        {isGroup ? <span id={id} className={labelClass}>{title}</span> : <label htmlFor={id} className={labelClass}>{title}</label>}
        {q.type === 'text' && (
          <span className={`tabular shrink-0 text-sm ${isOver ? 'font-semibold text-danger-fg' : 'text-slate-600'}`}>
            {words}{q.word_limit ? ` / ${q.word_limit}` : ''} words{isOver ? ', over the limit' : ''}
          </span>
        )}
      </div>
      {q.help_text && <p className="text-sm text-slate-600">{q.help_text}</p>}

      {q.type === 'text' && (
        <textarea
          id={id}
          {...invalid}
          value={answer}
          onChange={(e) => onChange(e.target.value)}
          rows={rows}
          maxLength={20000}
          className={`${inputClass} ${isOver ? 'border-danger! focus:ring-danger!' : ''}`}
        />
      )}

      {(q.type === 'short_text' || q.type === 'link' || q.type === 'date') && (
        <input
          id={id}
          {...invalid}
          type={q.type === 'link' ? 'url' : q.type === 'date' ? 'date' : 'text'}
          value={answer}
          onChange={(e) => onChange(e.target.value)}
          min={q.type === 'date' ? DATE_MIN : undefined}
          max={q.type === 'date' ? DATE_MAX : undefined}
          placeholder={q.type === 'link' ? 'https://' : undefined}
          maxLength={q.type === 'short_text' ? SHORT_TEXT_MAX : 2000}
          className={`${inputClass} ${q.type === 'date' ? 'w-auto!' : ''}`}
        />
      )}

      {q.type === 'dropdown' && (
        <select
          id={id}
          {...invalid}
          value={q.options.includes(answer) ? answer : ''}
          onChange={(e) => onChange(e.target.value)}
          className={inputClass}
        >
          <option value="">Select an option…</option>
          {q.options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      )}

      {isGroup && (
        <div role={q.type === 'checkbox' ? 'group' : 'radiogroup'} aria-labelledby={id} {...invalid} className="space-y-3 pt-2">
          {q.options.map((o) => (
            <label key={o} className="flex items-center gap-3 text-base text-slate-700">
              <input
                type={q.type === 'checkbox' ? 'checkbox' : 'radio'}
                name={id}
                checked={q.type === 'checkbox' ? selectedOptions(answer).includes(o) : answer === o}
                onChange={() => onChange(q.type === 'checkbox' ? toggleOption(answer, o, q.options) : o)}
                className="h-[18px] w-[18px] shrink-0 accent-selected"
              />
              {o}
            </label>
          ))}
        </div>
      )}
      <FieldProblem name={q.key} message={problem} />
    </div>
  )
}
