import type { ReactNode } from 'react'
import { answersProblem, combineProblems, filesProblem, profileProblem, selectedOptions, type FormProblem } from '../../lib/applicationForm'
import { isFieldName, questionKey, type FieldName } from '../../lib/formLayout'
import { countWords } from '../../lib/wordCount'
import { HEAR_ABOUT_LABELS, STANDING_LABELS, type FormStep } from '../../types'
import { ChevronRightIcon } from '../icons'
import Steps, { type Step } from '../Steps'
import { Card, linkClass, Meter } from '../ui'
import { FormField, fieldLabel, fieldSpan, type FormHandlers, type FormValues } from './FormField'

/** What stops this step being finished, or null. */
export function stepProblem(step: FormStep, values: FormValues, savedGradYear?: number): FormProblem | null {
  return combineProblems(
    profileProblem(values.form, step.fields, values.cycle, savedGradYear),
    answersProblem(values.questions.filter((q) => step.fields.includes(`q:${q.key}`)), values.responses),
    filesProblem(values.form, step.fields),
  )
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
  problems,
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
  /** What to say is wrong, by field. */
  problems?: Record<string, string>
  /** Shown under the row of steps: why the step they asked for didn't open. */
  notice?: ReactNode
  /** Shown under the review, such as the box to tick before submitting. */
  confirm?: ReactNode
  footer: ReactNode
} & FormHandlers) {
  const step = steps[current]
  const total = steps.length + 1
  const titles = [...steps.map((s) => s.title || 'Untitled step'), 'Review & Submit']
  const track = titles.map((label, i): Step => ({
    key: steps[i]?.id ?? 'review',
    label,
    state: i === current ? 'active' : i < steps.length && done(i) ? 'complete' : 'upcoming',
    // Also when it can't open yet: `onStep` then says what is unfinished.
    onOpen: () => onStep(i),
  }))
  return (
    <div className="@container space-y-6">
      <Card className="hidden px-7 py-6 @xl:block">
        <Steps steps={track} />
      </Card>
      {/* No room for the row, so it folds into a list. */}
      <Card className="px-5 @xl:hidden">
        <details key={current} className="group">
          <summary className="cursor-pointer list-none py-4 [&::-webkit-details-marker]:hidden">
            <span className="flex items-center justify-between text-sm font-semibold text-slate-900">
              Step {current + 1} of {total}
              <ChevronRightIcon className="h-4 w-4 text-slate-600 transition-transform group-open:rotate-90" />
            </span>
            <span className="my-2 block">
              <Meter value={current + 1} total={total} label={`Step ${current + 1} of ${total}`} />
            </span>
            {current < steps.length && <span className="text-sm text-slate-600">Next: {titles[current + 1]}</span>}
          </summary>
          <div className="pb-5">
            <Steps vertical steps={track} />
          </div>
        </details>
      </Card>

      {notice}

      <Card className="space-y-6 px-5 py-6 @xl:px-7">
        <div>
          <p className="hidden text-sm text-slate-600 @xl:block">
            Step {current + 1} of {total}
          </p>
          <h2 className="text-xl font-semibold text-slate-900">{titles[current]}</h2>
          <p className="mt-1 text-base text-slate-700">{step ? step.description : 'Check everything before you submit.'}</p>
        </div>

        {step ? (
          <div className="grid grid-cols-6 gap-x-5 gap-y-5">
            {step.fields.map((name) => (
              <div key={name} className={fieldSpan(name)}>
                <FormField name={name} values={values} problem={problems?.[name]} {...on} />
              </div>
            ))}
          </div>
        ) : (
          <>
            <div className="divide-y divide-slate-200">
              {steps.map((s, i) => (
                <ReviewStep key={s.id} step={s} values={values} onEdit={() => onStep(i)} />
              ))}
            </div>
            {confirm}
          </>
        )}
      </Card>
      {footer}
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

function ReviewStep({ step, values, onEdit }: { step: FormStep; values: FormValues; onEdit: () => void }) {
  const title = step.title || 'Untitled step'
  return (
    <section className="space-y-4 py-6 first:pt-0">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-base font-semibold text-slate-900">{title}</h3>
        <button type="button" onClick={onEdit} aria-label={`Edit ${title}`} className={linkClass}>
          Edit
        </button>
      </div>
      <dl className="grid gap-x-5 gap-y-4 @xl:grid-cols-2">
        {step.fields.map((name) => {
          const q = values.questions.find((x) => x.key === questionKey(name))
          const answer = q ? (values.responses[q.id] ?? '') : isFieldName(name) ? fieldValue(name, values) : ''
          return (
            <div key={name} className={`min-w-0 break-words ${q ? '@xl:col-span-2' : ''}`}>
              <dt className="flex justify-between gap-3 text-sm text-slate-600">
                {q ? q.prompt : isFieldName(name) && fieldLabel(name, values)}
                {q?.type === 'text' && (
                  <span className="tabular shrink-0">
                    {countWords(answer)}
                    {q.word_limit ? ` / ${q.word_limit}` : ''} words
                  </span>
                )}
              </dt>
              <dd className="mt-0.5 text-base whitespace-pre-wrap text-slate-900">
                {(q?.type === 'checkbox' ? selectedOptions(answer).join(', ') : answer) || (
                  <span className="text-slate-600">Not answered</span>
                )}
              </dd>
            </div>
          )
        })}
      </dl>
    </section>
  )
}
