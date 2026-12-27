import type { Question } from '../api/applications'
import type { Cycle, GpaType } from '../types'
import { UCLA_MAJORS } from './uclaData'
import { countWords } from './wordCount'

/**
 * The rules behind the applicant form (`/apply`): when it is open, which
 * optional fields this cycle asks for, and what counts as an answer.
 */

export type ApplicationWindow = 'none' | 'upcoming' | 'open' | 'closed'

/**
 * Whether a cycle is taking applications. The Worker enforces the same rule on
 * submit (data/applications.submitApplication); this only decides what to show.
 */
export function applicationWindow(
  cycle: Pick<Cycle, 'is_active' | 'applications_open_at' | 'applications_close_at'> | null | undefined,
  now: Date = new Date(),
): ApplicationWindow {
  if (!cycle?.is_active) return 'none'
  if (now < new Date(cycle.applications_open_at)) return 'upcoming'
  return now <= new Date(cycle.applications_close_at) ? 'open' : 'closed'
}

/**
 * The graduation years this cycle accepts; +6 covers transfers and 5th years.
 * Measured from the cycle rather than today, so it does not shift under someone
 * editing across New Year. The Worker enforces the same range
 * (requireGradYear in server/src/data/applications.ts).
 */
export function gradYearRange(cycleYear: number): { min: number; max: number } {
  return { min: cycleYear, max: cycleYear + 6 }
}

/**
 * Take a stored majors string ("Economics, Mathematics") apart again.
 *
 * Not a plain split: some majors contain commas ("Ecology, Behavior, and
 * Evolution"), so the longest major the text starts with is the first one, and
 * whatever follows is the second. Text naming no known major, as in an old
 * import, comes back whole rather than cut up.
 */
export function splitMajors(stored: string): { primary: string; secondary: string } {
  const text = stored.trim()
  const primary = UCLA_MAJORS
    .filter((m) => text === m || text.startsWith(`${m}, `))
    .sort((a, b) => b.length - a.length)[0]
  if (!primary) return { primary: text, secondary: '' }
  return { primary, secondary: text.slice(primary.length + 2).trim() }
}

/** The major options, plus the stored value if the list no longer has it, so the select can show it. */
export const majorOptions = (current: string): string[] =>
  !current || UCLA_MAJORS.includes(current) ? UCLA_MAJORS : [current, ...UCLA_MAJORS]

/**
 * Which GPA to ask for. In the fall, first-years have no UCLA grades yet: a
 * freshman reports high school, a transfer their community college. A transfer
 * is a first-year graduating within two years of the cycle, which is how the
 * database files them (derive_grade_cohort in db/schema.sql).
 */
export function gpaQuestion(
  cycle: Pick<Cycle, 'season' | 'year'> | null | undefined,
  standing: string,
  gradYear: number,
): { type: GpaType; label: string; hint: string } {
  if (cycle?.season !== 'fall' || standing !== 'freshman') {
    return { type: 'college', label: 'Cumulative college GPA', hint: 'Overall cumulative UCLA GPA, up to 4.00.' }
  }
  if (gradYear && gradYear <= cycle.year + 2) {
    return {
      type: 'college',
      label: 'Community college GPA',
      hint: 'Transfers applying in Fall report their community college GPA, up to 4.00.',
    }
  }
  return {
    type: 'high_school',
    label: 'High school GPA',
    hint: 'Unweighted, up to 4.00. Transfers: enter your graduation year above, and this will ask for your community college GPA.',
  }
}

/** The profile fields an admin can switch off in the Application Designer. */
export type OptionalField =
  | 'middle_name'
  | 'phone'
  | 'minor'
  | 'gpa'
  | 'hear_about'
  | 'resume'
  | 'name_blocked_resume'
  | 'headshot'

/** On unless the designer switched it off, which is how the designer reads it too. */
export function fieldEnabled(config: Cycle['field_config'], field: OptionalField): boolean {
  return config?.[field]?.enabled !== false
}

/**
 * A checkbox answer is several options in one string, one per line. Not commas:
 * an option may contain one.
 */
export const selectedOptions = (answer: string): string[] => answer.split('\n').filter(Boolean)

/** Tick or untick `option`, keeping the order the admin listed the options in. */
export function toggleOption(answer: string, option: string, options: string[]): string {
  const chosen = new Set(selectedOptions(answer))
  if (!chosen.delete(option)) chosen.add(option)
  return options.filter((o) => chosen.has(o)).join('\n')
}

/** What step 1 needs to know about the form; a slice of the page's form state. */
export interface ProfileFields {
  first_name: string
  middle_name: string
  last_name: string
  email: string
  phone: string
  standing: string
  grad_year: number
  majors: string
  gpa: number
}

/** A message for the applicant, and the fields it is about. */
export interface ProfileProblem {
  message: string
  fields: (keyof ProfileFields)[]
}

/**
 * What is wrong with step 1, in words that name the field, or null when it is
 * ready. Empty fields are listed together; a bad value is explained on its own.
 *
 * `savedGradYear` is the year already on a submitted application, which is
 * accepted even outside the range so it cannot block an unrelated edit.
 */
export function profileProblem(
  form: ProfileFields,
  config: Cycle['field_config'],
  cycleYear: number,
  savedGradYear?: number,
): ProfileProblem | null {
  const required: [keyof ProfileFields, string, boolean][] = [
    ['first_name', 'first name', !form.first_name.trim()],
    ['last_name', 'last name', !form.last_name.trim()],
    ['email', 'email address', !form.email.trim()],
    ['phone', 'phone number', fieldEnabled(config, 'phone') && !form.phone.trim()],
    ['standing', 'years at UCLA', !form.standing],
    ['grad_year', 'graduation year', !form.grad_year],
    ['majors', 'primary major', !form.majors.trim()],
    ['gpa', 'GPA', fieldEnabled(config, 'gpa') && !form.gpa],
  ]
  const missing = required.filter(([, , empty]) => empty)
  if (missing.length > 0) {
    return {
      message: `Please fill in: ${missing.map(([, label]) => label).join(', ')}.`,
      fields: missing.map(([field]) => field),
    }
  }

  // The Worker's limits (ApplicationSubmissionSchema), said before step 4.
  for (const [field, label, max] of [
    ['first_name', 'first name', 100],
    ['middle_name', 'middle name', 100],
    ['last_name', 'last name', 100],
    ['email', 'email address', 254],
    ['phone', 'phone number', 40],
  ] as const) {
    if (form[field].length > max) {
      return { message: `Your ${label} is too long. Use ${max} characters or fewer.`, fields: [field] }
    }
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
    return { message: 'Enter a valid email address.', fields: ['email'] }
  }

  const { min, max } = gradYearRange(cycleYear)
  if (form.grad_year !== savedGradYear && (form.grad_year < min || form.grad_year > max)) {
    return { message: `Enter a graduation year between ${min} and ${max}.`, fields: ['grad_year'] }
  }
  if (fieldEnabled(config, 'gpa') && (form.gpa < 0 || form.gpa > 4)) {
    return { message: 'Enter your unweighted GPA, which can be at most 4.00.', fields: ['gpa'] }
  }
  return null
}

export interface ApplicationDraft<Form> {
  form: Form
  responses: Record<string, string>
  currentStep: number
  /**
   * The submitted application these edits started from, serialized; absent for
   * an application not submitted yet.
   */
  base?: string
}

/**
 * Read a saved draft, or null if there is none that applies now. `base` must
 * match: edits made against an older version of the application (it has since
 * been saved from another tab, or corrected by an admin) would overwrite the
 * newer one, and a pre-submission draft is not an edit at all.
 */
export function readDraft<Form>(raw: string | null, base?: string): ApplicationDraft<Form> | null {
  if (!raw) return null
  try {
    const draft = JSON.parse(raw) as ApplicationDraft<Form>
    return draft?.form && draft.base === base ? draft : null
  } catch {
    return null
  }
}

export const wordLimit = (q: Pick<Question, 'word_limit'>): number => q.word_limit || 250

type AnswerRules = Pick<Question, 'type' | 'options' | 'is_required' | 'word_limit'>

/**
 * What is wrong with an answer, or null when it may be submitted. Only written
 * answers have a word limit; a choice must be one of the options as they stand
 * now, so an answer restored from an old draft is caught if the admin has since
 * reworded the question.
 */
function answerProblem(q: AnswerRules, answer: string): string | null {
  if (!answer.trim()) return q.is_required ? 'Please answer' : null
  if (q.type === 'text') {
    const words = countWords(answer)
    if (words > wordLimit(q)) return `Your answer is ${words} words, over the ${wordLimit(q)}-word limit, for`
    return words === 0 && q.is_required ? 'Please answer' : null
  }
  const chosen = q.type === 'checkbox' ? selectedOptions(answer) : [answer]
  return chosen.every((c) => q.options.includes(c)) ? null : 'The options have changed, so please answer again:'
}

export const answerIsValid = (q: AnswerRules, answer: string): boolean => answerProblem(q, answer) === null

/** The first problem in step 2, naming its question, or null when it is ready. */
export function answersProblem(
  questions: (AnswerRules & Pick<Question, 'id' | 'prompt'>)[],
  responses: Record<string, string>,
): string | null {
  for (const q of questions) {
    const problem = answerProblem(q, responses[q.id] ?? '')
    if (problem) return `${problem} \u201c${q.prompt.length > 80 ? `${q.prompt.slice(0, 80).trimEnd()}\u2026` : q.prompt}\u201d`
  }
  return null
}

/** Which files step 3 still needs, or null when it is ready. */
export function filesProblem(
  form: { resume_filename: string; name_blocked_resume_filename: string; headshot_filename: string },
  config: Cycle['field_config'],
): string | null {
  const missing = [
    fieldEnabled(config, 'resume') && !form.resume_filename && 'resume',
    fieldEnabled(config, 'name_blocked_resume') && !form.name_blocked_resume_filename && 'name-blocked resume',
    fieldEnabled(config, 'headshot') && !form.headshot_filename && 'headshot photo',
  ].filter(Boolean)
  return missing.length > 0 ? `Please upload: ${missing.join(', ')}.` : null
}
