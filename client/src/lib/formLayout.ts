import type { Question } from '../api/applications'
import type { Cycle, FormLayout, FormStep } from '../types'
import { fieldEnabled } from './applicationForm'

/**
 * How an application form is put together. `cycles.form_layout` holds the steps,
 * and each step lists what is on it: a standard field by name ("gpa"), or a
 * question as "q:" and its key ("q:why_tbg").
 */

export interface FieldSpec {
  label: string
  required: boolean
  help: string
  /** Columns out of six. */
  width: 2 | 3 | 6
  /** Always on the form: cohorts, duplicate checks and the review screens read it. */
  locked?: boolean
}

/** The fields saved to the applicant's profile. The Worker keeps the same names in server/src/lib/formLayout.ts. */
export const FIELDS = {
  first_name: { label: 'First name', required: true, help: '', width: 2, locked: true },
  middle_name: { label: 'Middle name', required: false, help: '', width: 2 },
  last_name: { label: 'Last name', required: true, help: '', width: 2, locked: true },
  email: { label: 'Email address', required: true, help: '', width: 3, locked: true },
  phone: { label: 'Phone number', required: true, help: '', width: 3 },
  standing: {
    label: 'How many years have you attended UCLA?',
    required: true,
    help: 'Transfers: count only your years at UCLA, so choose 0 – 1 if this is your first. You can’t change this after you submit.',
    width: 3,
    locked: true,
  },
  grad_year: { label: 'Expected graduation year', required: true, help: '', width: 3, locked: true },
  major: { label: 'Primary major / Pre-major', required: true, help: '', width: 2, locked: true },
  second_major: { label: 'Double major', required: false, help: '', width: 2, locked: true },
  minor: { label: 'Minor', required: false, help: '', width: 2 },
  // Its label and help follow the applicant's year and term: see gpaQuestion.
  gpa: { label: 'GPA', required: true, help: '', width: 3 },
  hear_about: { label: 'How did you hear about The Bruin Group?', required: false, help: '', width: 6 },
  resume: { label: 'Resume', required: true, help: 'Standard 1-page PDF resume with full details.', width: 2 },
  name_blocked_resume: {
    label: 'Name-blocked resume',
    required: true,
    help: 'PDF with name, email, and phone blacked out for blind Round 1 grading.',
    width: 2,
  },
  headshot: {
    label: 'Headshot photo',
    required: true,
    help: 'Professional portrait photo (JPG, PNG, WEBP). iPhone .HEIC photos are not supported.',
    width: 2,
  },
} satisfies Record<string, FieldSpec>

export type FieldName = keyof typeof FIELDS
export const FIELD_NAMES = Object.keys(FIELDS) as FieldName[]

export const isFieldName = (ref: string): ref is FieldName => Object.hasOwn(FIELDS, ref)
export const fieldSpec = (name: FieldName): FieldSpec => FIELDS[name]

export const questionRef = (key: string) => `q:${key}`
/** The question key in a reference, or null when it names a standard field. */
export const questionKey = (ref: string): string | null => (ref.startsWith('q:') ? ref.slice(2) : null)

/** The help text to show: the admin's, else the standard wording. */
export const helpFor = (name: FieldName, help: FormLayout['help']): string => help?.[name] ?? fieldSpec(name).help

const PROFILE_STEP: FieldName[] = [
  'first_name', 'middle_name', 'last_name', 'email', 'phone', 'standing', 'grad_year',
  'major', 'second_major', 'minor', 'gpa', 'hear_about',
]

/** The three steps every form had before they could be edited. */
function standardSteps(config: Cycle['field_config'], keys: string[]): FormStep[] {
  // Locked fields are never in field_config, so they always count as on.
  const on = (names: FieldName[]): string[] => names.filter((n) => fieldEnabled(config, n))
  // This was a field on the first step before it was a question.
  const isHearAbout = (k: string) => k === 'hear_about'
  return [
    {
      id: 'profile',
      title: 'Background & Academics',
      description: 'Provide your personal contact information and UCLA academic details.',
      fields: [...on(PROFILE_STEP), ...keys.filter(isHearAbout).map(questionRef)],
    },
    {
      id: 'written',
      title: 'Written Responses',
      description: 'Answer each question. Written answers have a word limit.',
      fields: keys.filter((k) => !isHearAbout(k)).map(questionRef),
    },
    {
      id: 'documents',
      title: 'Document Uploads',
      description: 'Upload each file below. PDFs up to 10MB, photos up to 5MB.',
      fields: on(['resume', 'name_blocked_resume', 'headshot']),
    },
  ]
}

/**
 * A cycle's steps, ready to draw. Anything the layout names that no longer exists
 * is dropped, and a question it does not mention goes on the last step, so a
 * required question can never be missing from the form.
 */
export function formSteps(
  cycle: Pick<Cycle, 'form_layout' | 'field_config'> | null | undefined,
  questions: Pick<Question, 'key'>[],
): FormStep[] {
  const keys = questions.map((q) => q.key)
  const saved = cycle?.form_layout?.steps
  if (!saved?.length) return standardSteps(cycle?.field_config, keys)

  const known = new Set<string>([...FIELD_NAMES, ...keys.map(questionRef)])
  const steps = saved.map((s) => ({ ...s, fields: s.fields.filter((f) => known.has(f)) }))
  const placed = new Set(steps.flatMap((s) => s.fields))
  steps[steps.length - 1].fields.push(...keys.map(questionRef).filter((r) => !placed.has(r)))
  return steps
}
