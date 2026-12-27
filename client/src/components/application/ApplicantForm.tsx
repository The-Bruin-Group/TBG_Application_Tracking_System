import type { ReactNode } from 'react'
import { answerIsValid, answersProblem, filesProblem, profileProblem, selectedOptions, type FormProblem } from '../../lib/applicationForm'
import { isFieldName, questionKey, type FieldName } from '../../lib/formLayout'
import { countWords } from '../../lib/wordCount'
import { HEAR_ABOUT_LABELS, STANDING_LABELS, type FormStep } from '../../types'
import { CheckIcon } from '../icons'
import { Card } from '../ui'
import { FormField, fieldLabel, fieldSpan, type FormHandlers, type FormValues } from './FormField'

/** What stops this step being finished, or null. */
export function stepProblem(step: FormStep, values: FormValues, savedGradYear?: number): FormProblem | null {
  const profile = profileProblem(values.form, step.fields, values.cycle.year, savedGradYear)
  if (profile) return profile
  const asked = values.questions.filter((q) => step.fields.includes(`q:${q.key}`))
  const message = answersProblem(asked, values.responses)
  if (message) {
    const bad = asked.filter((q) => !answerIsValid(q, values.responses[q.id] ?? ''))
    return { message, fields: bad.map((q) => `q:${q.key}`) }
  }
  return filesProblem(values.form, step.fields)
}

/**
 * The application form an applicant fills in: the row of steps, the step they are
 * on, and a last step to check it all. Used by /apply and by the builder's preview.
 */
export function ApplicantForm({
  steps,
  current,
  onStep,
  canOpen,
  done,
  values,
  problem,
  notice,
  confirm,
  footer,
  ...on
}: {
  steps: FormStep[]
  /** Index into `steps`; the length of it is the review step. */
  current: number
  onStep: (step: number) => void
  /** Whether a step looks open. `onStep` is called either way, to say why not. */
  canOpen: (step: number) => boolean
  done: (step: number) => boolean
  values: FormValues
  /** Fields to mark, and the id of the message about them. */
  problem?: { id: string; fields: string[] }
  /** Shown under the row of steps: why the step they asked for didn't open. */
  notice?: ReactNode
  /** Shown under the review, such as the box to tick before submitting. */
  confirm?: ReactNode
  footer: ReactNode
} & FormHandlers) {
  const step = steps[current]
  return (
    <div className="@container space-y-6">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))] gap-2">
        {[...steps.map((s) => s.title), 'Review & Submit'].map((title, i) => {
          const isCurrent = i === current
          const isDone = i < steps.length && done(i)
          return (
            <button
              key={i}
              type="button"
              aria-current={isCurrent ? 'step' : undefined}
              onClick={() => onStep(i)}
              className={`flex items-center gap-3 rounded-xl border p-3 text-left transition-all ${canOpen(i) ? '' : 'opacity-70'} ${
                isCurrent
                  ? 'border-bruin-600 bg-bruin-50/60 ring-2 ring-bruin-500/20'
                  : isDone
                    ? 'border-success/30 bg-success-bg/40 hover:bg-success-bg/80'
                    : 'border-slate-200 bg-white'
              }`}
            >
              <span
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold ${
                  isCurrent ? 'bg-bruin-600 text-white' : isDone ? 'bg-success text-white' : 'bg-slate-100 text-slate-600'
                }`}
              >
                {isDone && !isCurrent ? <CheckIcon className="h-4 w-4" /> : i + 1}
              </span>
              <span className={`min-w-0 text-xs font-semibold ${isCurrent ? 'text-bruin-900' : 'text-slate-700'}`}>
                {title || 'Untitled step'}
              </span>
            </button>
          )
        })}
      </div>

      {notice}

      <Card className="space-y-6 px-4 py-6 @lg:px-6">
        <div className="border-b border-slate-100 pb-3">
          <h3 className="text-base font-semibold text-slate-900">
            Step {current + 1}: {step ? step.title || 'Untitled step' : 'Review & Submit'}
          </h3>
          <p className="text-xs text-slate-500">{step ? step.description : 'Check everything below before you submit.'}</p>
        </div>

        {step ? (
          <div className="grid grid-cols-6 gap-x-4 gap-y-5">
            {step.fields.map((name) => (
              <div key={name} className={fieldSpan(name)}>
                <FormField
                  name={name}
                  values={values}
                  problemId={problem?.fields.includes(name) ? problem.id : undefined}
                  {...on}
                />
              </div>
            ))}
          </div>
        ) : (
          <>
            {steps.map((s, i) => (
              <ReviewStep key={s.id} step={s} number={i + 1} values={values} onEdit={() => onStep(i)} />
            ))}
            {confirm}
          </>
        )}
        {footer}
      </Card>
    </div>
  )
}

/** A standard field's value, as the review step shows it. */
function fieldValue(name: FieldName, { form }: FormValues): string {
  switch (name) {
    case 'standing':
      return form.standing ? STANDING_LABELS[form.standing] : ''
    case 'major':
      return form.primary_major
    case 'second_major':
      return form.secondary_major || 'None'
    case 'minor':
      return form.minor || 'None'
    case 'grad_year':
      return form.grad_year ? String(form.grad_year) : ''
    case 'gpa':
      return form.gpa ? form.gpa.toFixed(2) : ''
    case 'hear_about':
      return form.hear_about.map((h) => HEAR_ABOUT_LABELS[h]).join(', ')
    case 'resume':
    case 'name_blocked_resume':
    case 'headshot':
      return form[`${name}_filename`]
    default:
      return form[name]
  }
}

function ReviewStep({
  step,
  number,
  values,
  onEdit,
}: {
  step: FormStep
  number: number
  values: FormValues
  onEdit: () => void
}) {
  return (
    <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 @lg:p-5">
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-2.5">
        <h4 className="text-sm font-semibold text-slate-900">
          {number}. {step.title || 'Untitled step'}
        </h4>
        <button
          type="button"
          onClick={onEdit}
          className="shrink-0 text-xs font-semibold text-bruin-700 hover:text-bruin-900 hover:underline"
        >
          Edit step {number}
        </button>
      </div>
      <dl className="grid gap-x-4 gap-y-3 text-xs @lg:grid-cols-3">
        {step.fields.map((name) => {
          const q = values.questions.find((x) => x.key === questionKey(name))
          const answer = q ? (values.responses[q.id] ?? '') : isFieldName(name) ? fieldValue(name, values) : ''
          return (
            <div key={name} className={`min-w-0 break-words ${q ? '@lg:col-span-3' : ''}`}>
              <dt className="flex justify-between gap-3 text-slate-500">
                {q ? q.prompt : isFieldName(name) && fieldLabel(name, values)}
                {q?.type === 'text' && (
                  <span className="shrink-0">
                    {countWords(answer)}
                    {q.word_limit ? ` / ${q.word_limit}` : ''} words
                  </span>
                )}
              </dt>
              <dd className={`mt-0.5 whitespace-pre-wrap text-slate-800 ${q?.type === 'text' ? 'leading-relaxed' : 'font-semibold'}`}>
                {(q?.type === 'checkbox' ? selectedOptions(answer).join(', ') : answer) || (
                  <span className="font-normal italic text-slate-500">Not answered</span>
                )}
              </dd>
            </div>
          )
        })}
      </dl>
    </section>
  )
}
