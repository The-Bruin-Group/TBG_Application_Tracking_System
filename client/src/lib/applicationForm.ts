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
  last_name: string
  email: string
  phone: string
  standing: string
  grad_year: number
  majors: string
  gpa: number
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
): string | null {
  const missing = [
    !form.first_name.trim() && 'first name',
    !form.last_name.trim() && 'last name',
    !form.email.trim() && 'email address',
    fieldEnabled(config, 'phone') && !form.phone.trim() && 'phone number',
    !form.standing && 'years at UCLA',
    !form.grad_year && 'graduation year',
    !form.majors.trim() && 'primary major',
    fieldEnabled(config, 'gpa') && !form.gpa && 'GPA',
  ].filter(Boolean)
  if (missing.length > 0) return `Please fill in: ${missing.join(', ')}.`

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) return 'Enter a valid email address.'

  const { min, max } = gradYearRange(cycleYear)
  if (form.grad_year !== savedGradYear && (form.grad_year < min || form.grad_year > max)) {
    return `Enter a graduation year between ${min} and ${max}.`
  }
  if (fieldEnabled(config, 'gpa') && (form.gpa < 0 || form.gpa > 4)) {
    return 'Enter your unweighted GPA, which can be at most 4.00.'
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

/**
 * Whether an answer may be submitted. Only written answers have a word limit;
 * a choice must be one of the options as they stand now, so an answer restored
 * from an old draft is caught if the admin has since reworded the question.
 */
export function answerIsValid(
  q: Pick<Question, 'type' | 'options' | 'is_required' | 'word_limit'>,
  answer: string,
): boolean {
  if (!answer.trim()) return !q.is_required
  if (q.type === 'text') {
    const words = countWords(answer)
    return words <= wordLimit(q) && (words > 0 || !q.is_required)
  }
  const chosen = q.type === 'checkbox' ? selectedOptions(answer) : [answer]
  return chosen.every((c) => q.options.includes(c))
}
