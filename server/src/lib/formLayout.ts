import { HttpError } from '../authz/errors'
import type { FormSavePayload } from '../types'

/**
 * What an application form is made of. Fields are named in cycles.form_layout by
 * their own name ("gpa"), questions by "q:" and their key ("q:why_tbg").
 * The client's copy of these lists is client/src/lib/formLayout.ts.
 */

/** Always on the form: cohorts, duplicate checks and the review screens read them. */
export const LOCKED_FIELDS = [
  'first_name', 'last_name', 'email', 'standing', 'grad_year', 'major', 'second_major',
] as const

/** Fields an admin may take off the form. hear_about is only on cycles from before it became a question. */
export const STANDARD_FIELDS = [
  'middle_name', 'phone', 'minor', 'gpa', 'hear_about', 'resume', 'name_blocked_resume', 'headshot',
] as const

const CHOICES = ['multiple_choice', 'checkbox', 'dropdown']

const refuse = (message: string) => new HttpError(422, message)

/**
 * Check that a form hangs together (everything is placed once, nothing required is
 * missing), and return which standard fields it asks for, as field_config stores it.
 */
export function checkForm(form: FormSavePayload): Record<string, { enabled: boolean }> {
  const placed = form.steps.flatMap((s) => s.fields)
  if (new Set(placed).size !== placed.length) throw refuse('A field is on the form twice.')

  const questionRefs = form.questions.map((q) => `q:${q.key}`)
  if (new Set(questionRefs).size !== questionRefs.length) throw refuse('Two questions share a key.')

  const allowed = new Set<string>([...LOCKED_FIELDS, ...STANDARD_FIELDS, ...questionRefs])
  if (placed.some((f) => !allowed.has(f))) throw refuse('The form has a field that does not exist.')
  const missing = [...LOCKED_FIELDS, ...questionRefs].find((f) => !placed.includes(f))
  if (missing) throw refuse(`The form is missing ${missing}.`)

  for (const q of form.questions) {
    if (!CHOICES.includes(q.type)) continue
    if (q.options.length === 0) throw refuse(`"${q.prompt}" needs at least one option.`)
    if (new Set(q.options).size !== q.options.length) throw refuse(`"${q.prompt}" has the same option twice.`)
  }

  return Object.fromEntries(STANDARD_FIELDS.map((f) => [f, { enabled: placed.includes(f) }]))
}
