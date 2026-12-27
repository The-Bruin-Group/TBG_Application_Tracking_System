import { useEffect, useRef, useState, type ButtonHTMLAttributes } from 'react'
import type { QuestionType } from '../../api/applications'
import {
  QUESTION_TYPES,
  addQuestion,
  changeType,
  hasOptions,
  locate,
  patchQuestion,
  placeField,
  type EditorForm,
  type EditorQuestion,
} from '../../lib/formEditor'
import { fieldSpec, helpFor, isFieldName, questionKey, type FieldName } from '../../lib/formLayout'
import { ArrowDownIcon, ArrowUpIcon, CopyIcon, GripIcon, LockIcon, TrashIcon, XIcon } from '../icons'

const boxClass =
  'rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-800 outline-none focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500'
const underlineClass =
  'w-full border-b border-slate-200 bg-transparent px-1 py-1.5 text-sm text-slate-800 outline-none focus:border-bruin-500'

export function IconButton({ label, className = '', ...rest }: { label: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`grid h-9 w-9 shrink-0 cursor-pointer place-items-center rounded-lg text-slate-600 enabled:hover:bg-bruin-100 enabled:hover:text-bruin-900 disabled:cursor-not-allowed disabled:opacity-40 ${className}`}
      {...rest}
    />
  )
}

function Switch({ label, title, checked, onChange }: {
  label: string
  title?: string
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      title={title}
      onClick={() => onChange(!checked)}
      className="inline-flex cursor-pointer items-center gap-2 px-2 text-xs font-medium text-slate-700"
    >
      {label}
      <span className={`relative h-5 w-9 rounded-full transition-colors ${checked ? 'bg-bruin-800' : 'bg-slate-300'}`}>
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${checked ? 'left-4.5' : 'left-0.5'}`} />
      </span>
    </button>
  )
}

/** A field opened for editing, in its place on the form. */
export function FieldEditor({
  name,
  form,
  saved,
  answered,
  applications,
  onEdit,
  onSelect,
  onRemove,
  onDragStart,
}: {
  name: string
  form: EditorForm
  /** The form as last saved. */
  saved: EditorForm
  answered: ReadonlySet<string>
  applications: number
  onEdit: (form: EditorForm) => void
  onSelect: (name: string) => void
  onRemove: () => void
  onDragStart: (e: React.DragEvent) => void
}) {
  const [confirming, setConfirming] = useState(false)
  const card = useRef<HTMLDivElement>(null)

  // Opening a field replaces the button that was clicked, so the focus has to move.
  useEffect(() => {
    card.current?.querySelector<HTMLElement>('[data-first]')?.focus({ preventScroll: true })
    card.current?.scrollIntoView({ block: 'nearest' })
  }, [])

  const at = locate(form, name)
  if (!at) return null
  const step = form.steps[at.step]
  const key = questionKey(name)
  const question = key === null ? null : form.questions[key]
  const field = isFieldName(name) ? name : null
  const isAnswered = key !== null && answered.has(key)
  const locked = field !== null && !!fieldSpec(field).locked
  const removeLabel = isAnswered ? 'Hide from form' : question ? 'Delete' : 'Remove from form'

  return (
    <div
      ref={card}
      className="relative my-1 scroll-my-24 space-y-3 rounded-xl border border-bruin-500 bg-white px-4 pt-5 pb-2 shadow-lg shadow-bruin-950/10"
    >
      <Grip onDragStart={onDragStart} visible />

      {question && (
        <QuestionEditor
          question={question}
          fixedOptions={isAnswered ? (saved.questions[question.key]?.options.length ?? 0) : 0}
          isAnswered={isAnswered}
          onPatch={(changes) => onEdit(patchQuestion(form, question.key, changes))}
          onType={(type) => onEdit(changeType(form, question.key, type))}
        />
      )}
      {field && (
        <StandardEditor
          name={field}
          help={helpFor(field, form.help)}
          onHelp={(text) => onEdit({ ...form, help: { ...form.help, [field]: text } })}
        />
      )}

      {isAnswered && (
        <p className="text-xs text-slate-600">
          People have answered this, so its type and current options are fixed. You can still reword the question or add
          options.
        </p>
      )}
      {question && applications > 0 && !saved.questions[question.key] && (
        <p className="text-xs text-slate-600">
          {applications === 1
            ? 'The person who already applied won’t have an answer to this.'
            : `The ${applications} people who already applied won’t have an answer to this.`}
        </p>
      )}
      {confirming && (
        <div role="alert" className="space-y-2 rounded-lg bg-warning-bg px-3 py-2.5 text-xs text-warning-fg">
          <p>
            Members read the name-blocked resume in the resume round. Without it, they will have no resume to compare.
          </p>
          <div className="flex gap-4 font-semibold underline">
            <button type="button" className="cursor-pointer" onClick={onRemove}>Remove it anyway</button>
            <button type="button" className="cursor-pointer" onClick={() => setConfirming(false)}>Keep it</button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1 border-t border-slate-200 pt-2">
        <IconButton
          label="Move earlier"
          disabled={at.index === 0}
          onClick={() => onEdit(placeField(form, name, step.id, at.index - 1))}
        >
          <ArrowUpIcon />
        </IconButton>
        <IconButton
          label="Move later"
          disabled={at.index === step.fields.length - 1}
          onClick={() => onEdit(placeField(form, name, step.id, at.index + 1))}
        >
          <ArrowDownIcon />
        </IconButton>
        <select
          aria-label="Step"
          title="Move to another step"
          value={step.id}
          onChange={(e) => onEdit(placeField(form, name, e.target.value))}
          className={`${boxClass} max-w-44 !py-1.5 !text-xs`}
        >
          {form.steps.map((s, i) => (
            <option key={s.id} value={s.id}>
              Step {i + 1}: {s.title || 'Untitled step'}
            </option>
          ))}
        </select>
        <span className="flex-1" />
        {question && (
          <>
            <Switch
              label="Show in blind review"
              title="Whether members can read this answer before they know who wrote it"
              checked={question.blind_visible}
              onChange={(blind_visible) => onEdit(patchQuestion(form, question.key, { blind_visible }))}
            />
            <Switch
              label="Required"
              checked={question.is_required}
              onChange={(is_required) => onEdit(patchQuestion(form, question.key, { is_required }))}
            />
            <IconButton
              label="Duplicate"
              onClick={() => {
                const [next, ref] = addQuestion(form, { after: name }, question)
                onEdit(next)
                onSelect(ref)
              }}
            >
              <CopyIcon />
            </IconButton>
          </>
        )}
        {!locked && (
          <IconButton
            label={removeLabel}
            onClick={() => (name === 'name_blocked_resume' ? setConfirming(true) : onRemove())}
          >
            <TrashIcon />
          </IconButton>
        )}
      </div>
    </div>
  )
}

export function Grip({ onDragStart, visible = false }: { onDragStart: (e: React.DragEvent) => void; visible?: boolean }) {
  return (
    <span
      draggable
      onDragStart={onDragStart}
      title="Drag to reorder"
      aria-hidden
      className={`absolute -top-1.5 left-1/2 z-20 -ml-4 grid h-5 w-8 cursor-grab place-items-center text-slate-500 ${
        visible ? 'top-0' : 'opacity-0 group-hover:opacity-100'
      }`}
    >
      <GripIcon className="h-4 w-4" />
    </span>
  )
}

function StandardEditor({ name, help, onHelp }: { name: FieldName; help: string; onHelp: (text: string) => void }) {
  const spec = fieldSpec(name)
  return (
    <>
      <div>
        <p className="flex items-center gap-2 text-base font-semibold text-slate-900">
          <span>
            {spec.label}
            {spec.required && <span className="ml-1 text-danger">*</span>}
          </span>
          {spec.locked && <LockIcon className="h-4 w-4 text-slate-500" />}
        </p>
        <p className="mt-0.5 text-xs text-slate-600">
          {spec.locked
            ? 'Always on the form, because the review screens depend on it.'
            : name === 'gpa'
              ? 'Asks for a high school, community college or UCLA GPA, depending on the applicant.'
              : 'Standard field, saved to the applicant’s profile.'}{' '}
          You can move it or change its help text.
        </p>
      </div>
      <input
        data-first
        aria-label="Help text"
        value={help}
        maxLength={500}
        onChange={(e) => onHelp(e.target.value)}
        placeholder={name === 'gpa' ? 'Help text (leave blank to explain which GPA to enter)' : 'Help text (optional)'}
        className={underlineClass}
      />
    </>
  )
}

const ANSWER_HINT: Partial<Record<QuestionType, string>> = {
  short_text: 'Short answer',
  text: 'Long answer',
  link: 'https://',
  date: 'Month, day, year',
}

function QuestionEditor({
  question: q,
  fixedOptions,
  isAnswered,
  onPatch,
  onType,
}: {
  question: EditorQuestion
  /** How many options, from the top, people may already have picked. */
  fixedOptions: number
  isAnswered: boolean
  onPatch: (changes: Partial<EditorQuestion>) => void
  onType: (type: QuestionType) => void
}) {
  const options = useRef<HTMLDivElement>(null)
  const focusNext = useRef<number | null>(null)
  useEffect(() => {
    if (focusNext.current === null) return
    options.current?.querySelectorAll('input')[focusNext.current]?.focus()
    focusNext.current = null
  }, [q.options])

  const insertOption = (index: number) => {
    const spot = Math.max(index, fixedOptions)
    focusNext.current = spot
    onPatch({ options: q.options.toSpliced(spot, 0, '') })
  }
  const marker = (i: number) =>
    q.type === 'dropdown' ? (
      <span className="w-5 shrink-0 text-center text-xs text-slate-600">{i + 1}.</span>
    ) : (
      <span className={`h-4.5 w-4.5 shrink-0 border-2 border-slate-300 ${q.type === 'checkbox' ? 'rounded' : 'rounded-full'}`} />
    )

  return (
    <>
      <div className="grid items-start gap-3 sm:grid-cols-[minmax(0,1fr)_11rem]">
        <textarea
          data-first
          aria-label="Question"
          placeholder="Question"
          rows={1}
          maxLength={2000}
          value={q.prompt}
          onChange={(e) => onPatch({ prompt: e.target.value })}
          className="field-sizing-content w-full resize-none rounded-t-lg border-b border-slate-300 bg-slate-50 px-3 py-2 text-base font-medium text-slate-900 outline-none focus:border-bruin-500"
        />
        <select
          aria-label="Answer type"
          title={isAnswered ? 'People have answered this, so its type is fixed' : undefined}
          disabled={isAnswered}
          value={q.type}
          onChange={(e) => onType(e.target.value as QuestionType)}
          className={`${boxClass} w-full`}
        >
          {(Object.keys(QUESTION_TYPES) as QuestionType[]).map((t) => (
            <option key={t} value={t}>{QUESTION_TYPES[t]}</option>
          ))}
        </select>
      </div>
      <input
        aria-label="Help text"
        value={q.help_text}
        maxLength={1000}
        onChange={(e) => onPatch({ help_text: e.target.value })}
        placeholder="Help text (optional)"
        className={underlineClass}
      />

      {hasOptions(q.type) ? (
        <div ref={options} className="space-y-1">
          {q.options.map((option, i) => (
            <div key={i} className="flex items-center gap-2">
              {marker(i)}
              <input
                aria-label={`Option ${i + 1}`}
                placeholder={`Option ${i + 1}`}
                value={option}
                maxLength={300}
                readOnly={i < fixedOptions}
                onChange={(e) => onPatch({ options: q.options.with(i, e.target.value) })}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                  e.preventDefault()
                  insertOption(i + 1)
                }}
                className={`${underlineClass} read-only:border-transparent read-only:text-slate-600`}
              />
              {i >= fixedOptions && (
                <IconButton
                  label={`Remove option ${i + 1}`}
                  onClick={() => onPatch({ options: q.options.toSpliced(i, 1) })}
                >
                  <XIcon className="h-4 w-4" />
                </IconButton>
              )}
            </div>
          ))}
          <button
            type="button"
            onClick={() => insertOption(q.options.length)}
            className="cursor-pointer py-1 pl-7 text-xs font-semibold text-bruin-700 hover:underline"
          >
            Add option
          </button>
        </div>
      ) : (
        <p className="w-3/5 border-b border-dotted border-slate-300 px-1 py-1 text-sm text-slate-500">{ANSWER_HINT[q.type]}</p>
      )}

      {q.type === 'text' && (
        <label className="flex items-center gap-2 text-xs text-slate-700">
          Word limit
          <input
            inputMode="numeric"
            placeholder="None"
            value={q.word_limit}
            onChange={(e) => onPatch({ word_limit: e.target.value.replace(/\D/g, '').slice(0, 4) })}
            className={`${boxClass} w-20 !py-1`}
          />
        </label>
      )}
    </>
  )
}
