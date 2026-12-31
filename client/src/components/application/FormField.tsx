import type { ReactNode } from 'react'
import type { Question } from '../../api/applications'
import {
  gpaQuestion,
  gradYearRange,
  majorOptions,
  sameResumeTwice,
  setMajors,
  type ApplicationFormState,
} from '../../lib/applicationForm'
import { fieldSpec, helpFor, isFieldName, questionKey, type FieldName } from '../../lib/formLayout'
import { IMAGE_ACCEPT } from '../../lib/imageUploads'
import { UCLA_MINORS } from '../../lib/uclaData'
import { HEAR_ABOUT_LABELS, STANDING_LABELS, type Cycle, type DocumentKind, type FormLayout, type HearAbout, type Standing } from '../../types'
import { AnswerField } from '../AnswerField'
import { FieldProblem, markInvalid } from './FieldProblem'

/** Everything a field on the form needs, whichever field it is. */
export interface FormValues {
  cycle: Pick<Cycle, 'season' | 'year'>
  questions: Question[]
  help: FormLayout['help']
  form: ApplicationFormState
  responses: Record<string, string>
  /** Years at UCLA can't change once an application is in. */
  editing?: boolean
}

export interface FormHandlers {
  onChange: (changes: Partial<ApplicationFormState>) => void
  onAnswer: (questionId: string, answer: string) => void
  onFile: (kind: DocumentKind, file: File) => void
  /** Files still on their way. */
  uploading?: DocumentKind[]
  /** Why the last file chosen was not taken. */
  fileErrors?: Partial<Record<DocumentKind, string>>
}

/** Columns out of six; everything is full width when the form itself is narrow. */
const SPAN = { 2: '@lg:col-span-2', 3: '@lg:col-span-3', 6: '' }
export const fieldSpan = (ref: string) => `col-span-6 ${isFieldName(ref) ? SPAN[fieldSpec(ref).width] : ''}`

export const fieldLabel = (name: FieldName, { cycle, form }: Pick<FormValues, 'cycle' | 'form'>) =>
  name === 'gpa' ? gpaQuestion(cycle, form.standing, form.grad_year).label : fieldSpec(name).label

const controlClass =
  'w-full rounded-lg border border-slate-300 bg-field px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500'

export const SameResumeWarning = () => (
  <p role="status" className="rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning-fg">
    This is the same file as your resume. Upload a copy with your name, email and phone blacked out.
  </p>
)

/**
 * One field of the application form, standard or custom. The applicant's form, the
 * builder and its preview all draw fields with this, so they cannot disagree.
 */
export function FormField({
  name,
  values,
  problem,
  compact = false,
  ...on
}: {
  name: string
  values: FormValues
  /** What is wrong with what is in this field. */
  problem?: string
  /** Shorter answer boxes, for the builder. */
  compact?: boolean
} & FormHandlers) {
  const key = questionKey(name)
  if (key !== null) {
    const q = values.questions.find((x) => x.key === key)
    if (!q) return null
    return (
      <AnswerField
        question={q}
        answer={values.responses[q.id] ?? ''}
        onChange={(answer) => on.onAnswer(q.id, answer)}
        problem={problem}
        rows={compact ? 2 : 6}
      />
    )
  }
  return isFieldName(name) ? <StandardField name={name} values={values} problem={problem} {...on} /> : null
}

function StandardField({
  name,
  values,
  problem,
  onChange,
  onFile,
  uploading = [],
  fileErrors,
}: { name: FieldName; values: FormValues; problem?: string } & Omit<FormHandlers, 'onAnswer'>) {
  const { cycle, form, editing } = values
  const spec = fieldSpec(name)
  const uploadError = fileErrors?.[name as DocumentKind]
  const mark = markInvalid(name, uploadError ?? problem)
  const label = (
    <>
      {fieldLabel(name, values)}
      {spec.required ? (
        <span className="ml-1 text-danger">*</span>
      ) : (
        <span className="ml-1 text-xs font-normal text-slate-500">(optional)</span>
      )}
    </>
  )
  let help = helpFor(name, values.help)

  if (name === 'resume' || name === 'name_blocked_resume' || name === 'headshot') {
    const filename = form[`${name}_filename`]
    const choose = name === 'headshot' ? 'Choose photo' : 'Choose PDF'
    return (
      <div className="flex h-full flex-col justify-between rounded-xl border border-slate-200 bg-slate-50/50 p-4">
        <div className="space-y-1">
          <p className="text-sm font-medium text-slate-700">{label}</p>
          {help && <p className="text-xs text-slate-500">{help}</p>}
        </div>
        <div className="mt-4 space-y-2">
          {filename && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-card p-2.5 text-xs">
              <span className="truncate font-medium text-slate-800">{filename}</span>
              <span className="font-semibold text-success">Ready</span>
            </div>
          )}
          <label className="flex cursor-pointer items-center justify-center rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-on-primary shadow-xs transition hover:bg-primary-hover has-focus-visible:ring-2 has-focus-visible:ring-bruin-400 has-focus-visible:ring-offset-2">
            {uploading.includes(name) ? 'Uploading…' : filename ? 'Replace file' : choose}
            <input
              type="file"
              aria-label={`${filename ? 'Replace' : 'Choose'} ${spec.label.toLowerCase()}`}
              accept={name === 'headshot' ? IMAGE_ACCEPT : 'application/pdf'}
              disabled={uploading.includes(name)}
              {...mark}
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = '' // so choosing the same file again retries
                if (file) onFile(name, file)
              }}
            />
          </label>
          {name === 'name_blocked_resume' && sameResumeTwice(form) && <SameResumeWarning />}
          {/* An upload fails with no press of Continue, so it announces itself. */}
          <FieldProblem name={name} message={uploadError ?? problem} alert={!!uploadError} />
        </div>
      </div>
    )
  }

  if (name === 'hear_about') {
    return (
      <fieldset className="space-y-2 text-sm font-medium text-slate-700">
        <legend>{label}</legend>
        {help && <p className="text-xs font-normal text-slate-500">{help}</p>}
        {(Object.keys(HEAR_ABOUT_LABELS) as HearAbout[]).map((value) => (
          <label key={value} className="flex items-center gap-2 text-sm font-normal text-slate-700">
            <input
              type="checkbox"
              checked={form.hear_about.includes(value)}
              onChange={(e) =>
                onChange({
                  hear_about: e.target.checked
                    ? [...form.hear_about, value]
                    : form.hear_about.filter((item) => item !== value),
                })
              }
              className="h-4 w-4 rounded border-slate-300 text-bruin-600 focus:ring-bruin-500"
            />
            {HEAR_ABOUT_LABELS[value]}
          </label>
        ))}
      </fieldset>
    )
  }

  const select = (value: string, set: (v: string) => void, options: ReactNode, disabled = false) => (
    <select {...mark} value={value} onChange={(e) => set(e.target.value)} disabled={disabled} className={controlClass}>
      {options}
    </select>
  )
  const majorChoices = (current: string) => majorOptions(current).map((m) => <option key={m}>{m}</option>)

  let control: ReactNode
  switch (name) {
    case 'standing':
      if (editing) help = 'Locked after submission. Contact an admin if this needs to change.'
      control = select(form.standing, (v) => onChange({ standing: v as Standing }), (
        <>
          <option value="" disabled>Select years attended…</option>
          {(Object.keys(STANDING_LABELS) as Standing[]).map((s) => (
            <option key={s} value={s}>{STANDING_LABELS[s]}</option>
          ))}
        </>
      ), editing)
      break
    case 'major':
      control = select(form.primary_major, (v) => onChange(setMajors(v, form.secondary_major)), (
        <>
          <option value="" disabled>Select UCLA major…</option>
          {majorChoices(form.primary_major)}
        </>
      ))
      break
    case 'second_major':
      control = select(form.secondary_major || 'None', (v) => onChange(setMajors(form.primary_major, v)), (
        <>
          <option value="None">None (Single Major)</option>
          {majorChoices(form.secondary_major)}
        </>
      ))
      break
    case 'minor':
      control = select(form.minor || 'None', (v) => onChange({ minor: v === 'None' ? '' : v }), (
        <>
          <option value="None">None (No Minor)</option>
          {UCLA_MINORS.map((m) => <option key={m}>{m}</option>)}
        </>
      ))
      break
    case 'grad_year': {
      const { min, max } = gradYearRange(cycle.year)
      control = (
        <input
          {...mark}
          type="number"
          min={min}
          max={max}
          placeholder="YYYY"
          value={form.grad_year || ''}
          onChange={(e) => onChange({ grad_year: Number(e.target.value) })}
          className={controlClass}
        />
      )
      break
    }
    case 'gpa':
      help ||= gpaQuestion(cycle, form.standing, form.grad_year).hint
      control = (
        <input
          {...mark}
          type="number"
          step="0.01"
          min="0"
          max="4.0"
          value={form.gpa || ''}
          onChange={(e) => onChange({ gpa: Number(e.target.value) })}
          className={controlClass}
        />
      )
      break
    default:
      control = (
        <input
          {...mark}
          type={name === 'email' ? 'email' : 'text'}
          placeholder={name === 'email' ? 'you@ucla.edu' : name === 'phone' ? '(310) 555-0100' : undefined}
          value={form[name]}
          onChange={(e) => onChange({ [name]: e.target.value })}
          className={controlClass}
        />
      )
  }

  return (
    <div className="space-y-1">
      <label className="block space-y-1 text-sm font-medium text-slate-700">
        <span className="block">{label}</span>
        {control}
        {help && <span className="block text-xs font-normal text-slate-500">{help}</span>}
      </label>
      <FieldProblem name={name} message={problem} />
    </div>
  )
}
