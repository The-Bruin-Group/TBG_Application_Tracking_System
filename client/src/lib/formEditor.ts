import type { SavedForm, SavedQuestion } from '../api/questions'
import type { QuestionType } from '../api/applications'
import type { FormStep } from '../types'
import { FIELD_NAMES, fieldSpec, formSteps, isFieldName, questionKey, questionRef, type FieldName } from './formLayout'

/**
 * The application form while an admin edits it. Every change returns a new form,
 * so undo and discard are just keeping an old one.
 *
 * A question comes off the form by leaving `steps`. It stays in `questions`, which
 * is how an answered one is offered back; the save decides what happens to it.
 */
export interface EditorForm {
  steps: FormStep[]
  help: Record<string, string>
  questions: Record<string, EditorQuestion>
}

export interface EditorQuestion {
  key: string
  prompt: string
  help_text: string
  type: QuestionType
  options: string[]
  is_required: boolean
  blind_visible: boolean
  /** Text, so the box can be cleared. Empty means no limit. */
  word_limit: string
}

export const QUESTION_TYPES: Record<QuestionType, string> = {
  short_text: 'Short text',
  text: 'Paragraph',
  multiple_choice: 'Multiple choice',
  checkbox: 'Checkboxes',
  dropdown: 'Dropdown',
  link: 'Link',
  date: 'Date',
}

export const hasOptions = (type: QuestionType) =>
  type === 'multiple_choice' || type === 'checkbox' || type === 'dropdown'

const toEditor = (q: SavedQuestion): EditorQuestion => ({
  key: q.key,
  prompt: q.prompt,
  help_text: q.help_text ?? '',
  type: q.type,
  options: q.options ?? [],
  is_required: q.is_required,
  blind_visible: q.blind_visible,
  word_limit: q.word_limit ? String(q.word_limit) : '',
})

export function openForm(saved: SavedForm): EditorForm {
  const onForm = saved.questions.filter((q) => !q.archived_at)
  return {
    steps: formSteps({ form_layout: saved.layout, field_config: saved.field_config }, onForm),
    help: saved.layout?.help ?? {},
    questions: Object.fromEntries(saved.questions.map((q) => [q.key, toEditor(q)])),
  }
}

/** What the Worker saves: only the questions that are on the form, in form order. */
export function formPayload(form: EditorForm) {
  const steps = form.steps.map((s) => ({ ...s, title: s.title.trim(), description: s.description.trim() }))
  const keys = steps.flatMap((s) => s.fields).map(questionKey).filter((k) => k !== null)
  // Help that matches the standard wording is not a change worth storing.
  const help = Object.entries(form.help)
    .filter(([name, text]) => isFieldName(name) && text.trim() !== fieldSpec(name).help)
    .map(([name, text]) => [name, text.trim()])
    .sort(([a], [b]) => a.localeCompare(b))
  return {
    steps,
    help: Object.fromEntries(help) as Record<string, string>,
    questions: keys.map((key) => {
      const q = form.questions[key]
      return {
        key,
        prompt: q.prompt.trim(),
        help_text: q.help_text.trim() || null,
        type: q.type,
        options: hasOptions(q.type) ? q.options.map((o) => o.trim()) : [],
        is_required: q.is_required,
        blind_visible: q.blind_visible,
        word_limit: q.type === 'text' && q.word_limit ? Number(q.word_limit) : null,
      }
    }),
  }
}
export type FormPayload = ReturnType<typeof formPayload>

/** The first thing to fix before the form can be saved, or null. */
export function formProblem(form: EditorForm): string | null {
  const { steps, questions } = formPayload(form)
  if (steps.some((s) => !s.title)) return 'A step has no name'
  for (const q of questions) {
    if (!q.prompt) return 'A question has no text yet'
    const name = `“${q.prompt.length > 30 ? `${q.prompt.slice(0, 30).trimEnd()}…` : q.prompt}”`
    if (hasOptions(q.type)) {
      if (q.options.length === 0 || q.options.some((o) => !o)) return `${name} needs its options filled in`
      if (new Set(q.options).size !== q.options.length) return `${name} has the same option twice`
    }
    if (q.word_limit !== null && !(q.word_limit >= 1 && q.word_limit <= 5000)) {
      return `${name} needs a word limit between 1 and 5000`
    }
  }
  return null
}

export function locate(form: EditorForm, ref: string): { step: number; index: number } | null {
  for (const [step, s] of form.steps.entries()) {
    const index = s.fields.indexOf(ref)
    if (index >= 0) return { step, index }
  }
  return null
}

export const removeField = (form: EditorForm, ref: string): EditorForm => ({
  ...form,
  steps: form.steps.map((s) => ({ ...s, fields: s.fields.filter((f) => f !== ref) })),
})

/** Put `ref` at `index` in a step (the end, if not given), taking it from wherever it was. */
export function placeField(form: EditorForm, ref: string, stepId: string, index = Infinity): EditorForm {
  const steps = removeField(form, ref).steps.map((s) =>
    s.id === stepId ? { ...s, fields: s.fields.toSpliced(index, 0, ref) } : s,
  )
  return { ...form, steps }
}

/** Drop `ref` next to `target`, which may be in another step. */
export function placeBeside(form: EditorForm, ref: string, target: string, after: boolean): EditorForm {
  if (ref === target) return form
  const at = locate(removeField(form, ref), target)
  return at ? placeField(form, ref, form.steps[at.step].id, at.index + (after ? 1 : 0)) : form
}

export const patchQuestion = (form: EditorForm, key: string, changes: Partial<EditorQuestion>): EditorForm => ({
  ...form,
  questions: { ...form.questions, [key]: { ...form.questions[key], ...changes } },
})

const newId = () => crypto.randomUUID().replaceAll('-', '').slice(0, 12)

/** A new question, below `after` or at the end of a step. Returns its reference too. */
export function addQuestion(
  form: EditorForm,
  at: { after: string } | { stepId: string },
  from: Partial<EditorQuestion> = {},
): [EditorForm, string] {
  const question: EditorQuestion = {
    prompt: '',
    help_text: '',
    type: 'multiple_choice',
    options: ['Option 1'],
    is_required: true,
    blind_visible: true,
    word_limit: '',
    ...from,
    key: `q_${newId()}`,
  }
  const ref = questionRef(question.key)
  const next = { ...form, questions: { ...form.questions, [question.key]: question } }
  if ('stepId' in at) return [placeField(next, ref, at.stepId), ref]
  const spot = locate(form, at.after)
  if (!spot) return [placeField(next, ref, form.steps[form.steps.length - 1].id), ref]
  return [placeField(next, ref, form.steps[spot.step].id, spot.index + 1), ref]
}

/** Change the answer type, starting a list of options or hiding a likely name when that makes sense. */
export function changeType(form: EditorForm, key: string, type: QuestionType): EditorForm {
  const q = form.questions[key]
  return patchQuestion(form, key, {
    type,
    options: hasOptions(type) && q.options.length === 0 ? ['Option 1'] : q.options,
    // A LinkedIn link or a one-line answer often says who wrote it.
    blind_visible: type === 'link' || type === 'short_text' ? false : q.blind_visible,
  })
}

export function addStep(form: EditorForm, index = form.steps.length): [EditorForm, string] {
  const id = `s_${newId()}`
  return [{ ...form, steps: form.steps.toSpliced(index, 0, { id, title: 'Untitled step', description: '', fields: [] }) }, id]
}

const isPlaced = (form: EditorForm, ref: string) => locate(form, ref) !== null

/**
 * Standard fields an admin could add. "How did you hear about us?" is one only where
 * people applied before it was a question, so it can be put back where they answered it.
 */
export const missingFields = (form: EditorForm, applications: number): FieldName[] =>
  FIELD_NAMES.filter(
    (n) => !isPlaced(form, n) && (n !== 'hear_about' || (applications > 0 && !form.questions.hear_about)),
  )

/** Answered questions that are not on the form, which can be put back. */
export const hiddenQuestions = (form: EditorForm, answered: ReadonlySet<string>): EditorQuestion[] =>
  Object.values(form.questions).filter((q) => answered.has(q.key) && !isPlaced(form, questionRef(q.key)))
