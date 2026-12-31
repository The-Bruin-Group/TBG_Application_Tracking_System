import type { Question } from '../api/applications'
import type { Application, Cycle, DocumentSyncStatus, GpaType, HearAbout, Standing } from '../types'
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

/** On unless an admin took it off the form. */
export function fieldEnabled(config: Cycle['field_config'], field: string): boolean {
  return config?.[field]?.enabled !== false
}

/** The files this cycle asks for, told before starting: the blacked-out resume takes time to make. */
export const filesToPrepare = (config: Cycle['field_config']): string[] =>
  [
    ['resume', 'Your resume, as a PDF'],
    ['name_blocked_resume', 'A second copy of your resume with your name, email and phone blacked out, as a PDF'],
    ['headshot', 'A headshot, as a JPG, PNG or WebP'],
  ].flatMap(([field, label]) => (fieldEnabled(config, field) ? [label] : []))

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

/** The standard fields as the form holds them while someone fills it in. */
export const blankApplication = {
  first_name: '',
  middle_name: '',
  last_name: '',
  email: '',
  phone: '',
  // Empty, not a guess: with years at UCLA it decides who counts as a transfer.
  grad_year: 0,
  standing: '' as Standing | '',
  primary_major: '',
  secondary_major: '',
  majors: '',
  minor: '',
  gpa: 0,
  hear_about: [] as HearAbout[],
  resume_filename: '',
  resume_storage_path: '',
  resume_preview_url: '',
  resume_byte_size: 0,
  // Of files chosen here, to notice the same one in both resume boxes.
  resume_hash: '',
  name_blocked_resume_filename: '',
  name_blocked_resume_storage_path: '',
  name_blocked_resume_preview_url: '',
  name_blocked_resume_byte_size: 0,
  name_blocked_resume_hash: '',
  headshot_filename: '',
  headshot_storage_path: '',
  headshot_preview_url: '',
  headshot_byte_size: 0,
}
export type ApplicationFormState = typeof blankApplication

/** A file, unless an old import never copied it across: then the form asks for it again instead of calling it ready. */
const copied = (value: string | undefined, status: DocumentSyncStatus | undefined): string =>
  status === 'pending' || status === 'failed' ? '' : (value ?? '')

/** A submitted application as the form holds it: what editing starts from. */
export function fromApplication(app: Application): { form: ApplicationFormState; responses: Record<string, string> } {
  const majors = app.majors ?? app.major ?? ''
  const { primary, secondary } = splitMajors(majors)
  const responses: Record<string, string> = {}
  for (const r of app.responses) {
    if (r.prompt_id) responses[r.prompt_id] = r.answer
  }
  const resumeUrl = copied(app.resume_url, app.resume_sync_status)
  const blockedUrl = copied(app.name_blocked_resume_url, app.name_blocked_resume_sync_status)
  return {
    responses,
    form: {
      first_name: app.first_name ?? '',
      middle_name: app.middle_name ?? '',
      last_name: app.last_name ?? '',
      email: app.email ?? '',
      phone: app.phone ?? '',
      grad_year: app.grad_year ?? 0,
      standing: app.standing ?? '',
      primary_major: primary,
      secondary_major: secondary,
      majors,
      minor: app.minor ?? '',
      gpa: app.gpa ?? 0,
      hear_about: app.hear_about ?? [],
      resume_filename: copied(app.resume_filename, app.resume_sync_status),
      resume_storage_path: resumeUrl,
      resume_preview_url: resumeUrl,
      resume_byte_size: 0,
      resume_hash: '',
      name_blocked_resume_filename: copied(app.name_blocked_resume_filename, app.name_blocked_resume_sync_status),
      name_blocked_resume_storage_path: blockedUrl,
      name_blocked_resume_preview_url: blockedUrl,
      name_blocked_resume_byte_size: 0,
      name_blocked_resume_hash: '',
      headshot_filename: app.headshot_filename ?? '',
      headshot_storage_path: app.headshot_url ?? '',
      headshot_preview_url: '',
      headshot_byte_size: 0,
    },
  }
}

/** The change that sets both majors, which are stored as one string. */
export function setMajors(primary: string, secondary: string): Partial<ApplicationFormState> {
  const second = secondary === 'None' ? '' : secondary
  return { primary_major: primary, secondary_major: second, majors: [primary, second].filter(Boolean).join(', ') }
}

/** What stops a step being finished. */
export interface FormProblem {
  /** One message for the whole step. */
  message: string
  /** What is wrong with each field, shown next to it. */
  fields: Record<string, string>
}

const allOf = (fields: Record<string, string>): FormProblem | null => {
  const messages = Object.values(fields)
  if (messages.length === 0) return null
  return { message: messages.length === 1 ? messages[0] : `${messages.length} answers on this step need fixing.`, fields }
}

/** Several checks of one step as one problem, or null when none found any. */
export function combineProblems(...problems: (FormProblem | null)[]): FormProblem | null {
  const found = problems.filter((p) => p !== null)
  return found.length === 1 ? found[0] : allOf(Object.assign({}, ...found.map((p) => p.fields)))
}

/** In any format and any country. The Worker checks the same (server/src/data/applications.ts). */
export const isPhoneNumber = (phone: string) => phone.replace(/\D/g, '').length >= 7

/**
 * What is wrong with the profile fields on a step, or null when they are ready.
 * `fields` is what the step asks for.
 *
 * `savedGradYear` is the year already on a submitted application, which is
 * accepted even outside the range so it cannot block an unrelated edit.
 */
export function profileProblem(
  form: Pick<ApplicationFormState,
    'first_name' | 'middle_name' | 'last_name' | 'email' | 'phone' | 'grad_year' | 'primary_major' | 'gpa'
  > & { standing: string },
  fields: string[],
  cycle: Pick<Cycle, 'season' | 'year'>,
  savedGradYear?: number,
): FormProblem | null {
  const asked = (field: string) => fields.includes(field)
  const required: [string, string, boolean][] = [
    ['first_name', 'first name', !form.first_name.trim()],
    ['last_name', 'last name', !form.last_name.trim()],
    ['email', 'email address', !form.email.trim()],
    ['phone', 'phone number', !form.phone.trim()],
    ['standing', 'years at UCLA', !form.standing],
    ['grad_year', 'graduation year', !form.grad_year],
    ['major', 'primary major', !form.primary_major.trim()],
    ['gpa', 'GPA', !form.gpa],
  ]
  const missing = required.filter(([field, , empty]) => empty && asked(field))
  const wrong: Record<string, string> = {}

  if (asked('email') && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
    wrong.email = 'Enter a valid email address.'
  }
  if (asked('phone') && !isPhoneNumber(form.phone)) {
    wrong.phone = 'Enter a valid phone number, with the area code.'
  }
  const { min, max } = gradYearRange(cycle.year)
  if (asked('grad_year') && form.grad_year !== savedGradYear && (form.grad_year < min || form.grad_year > max)) {
    wrong.grad_year = `Enter a graduation year between ${min} and ${max}.`
  }
  if (asked('gpa') && (form.gpa < 0 || form.gpa > 4)) {
    const unweighted = gpaQuestion(cycle, form.standing, form.grad_year).type === 'high_school'
    wrong.gpa = `Enter ${unweighted ? 'your unweighted GPA,' : 'a GPA'} between 0.00 and 4.00.`
  }
  // The Worker's limits (ApplicationSubmissionSchema), said before the last step.
  for (const [field, label, limit] of [
    ['first_name', 'first name', 100],
    ['middle_name', 'middle name', 100],
    ['last_name', 'last name', 100],
    ['email', 'email address', 254],
    ['phone', 'phone number', 40],
  ] as const) {
    if (asked(field) && form[field].length > limit) {
      wrong[field] = `Your ${label} is too long. Use ${limit} characters or fewer.`
    }
  }
  for (const [field, label] of missing) wrong[field] = `Please fill in your ${label}.`

  const problem = allOf(wrong)
  // Only empty fields: one line can name them all.
  return problem && missing.length === Object.keys(wrong).length
    ? { ...problem, message: `Please fill in: ${missing.map(([, label]) => label).join(', ')}.` }
    : problem
}

/** Where a person's unsent answers for a cycle are kept in this browser. */
export const applicationDraftKey = (userId: string, cycleId: string) => `tbg_app_draft_${userId}_${cycleId}`

/** Whether signing out would erase answers this person has not submitted. */
export function hasUnsentApplication(userId: string): boolean {
  try {
    return Object.keys(localStorage).some((key) => key.startsWith(applicationDraftKey(userId, '')))
  } catch {
    return false // storage is blocked, so there is no draft either
  }
}

/** Whether this browser holds an application to this cycle that was started but never submitted. */
export function hasStartedApplication(userId: string, cycleId: string): boolean {
  try {
    return readDraft(localStorage.getItem(applicationDraftKey(userId, cycleId))) !== null
  } catch {
    return false // storage is blocked, so there is no draft either
  }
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

type AnswerRules = Pick<Question, 'type' | 'options' | 'is_required' | 'word_limit'>

/** The Worker's limit for a one-line answer (server/src/lib/answers.ts). */
export const SHORT_TEXT_MAX = 300

/** The dates a date question takes, the same as the Worker's: a typo such as 0206 is not an answer. */
export const DATE_MIN = '1900-01-01'
export const DATE_MAX = '2100-12-31'

/**
 * What is wrong with an answer, or null when it may be submitted. A choice must be
 * one of the options as they stand now, so an answer restored from an old draft is
 * caught if the admin has since changed the question.
 */
function answerProblem(q: AnswerRules, answer: string): string | null {
  const text = answer.trim()
  if (!text) return q.is_required ? 'Please answer this question.' : null
  switch (q.type) {
    case 'text': {
      const words = countWords(answer)
      if (q.word_limit && words > q.word_limit) {
        return `Your answer is ${words} words, over the ${q.word_limit}-word limit.`
      }
      return words === 0 && q.is_required ? 'Please answer this question.' : null
    }
    case 'short_text':
      return text.length > SHORT_TEXT_MAX ? `Use ${SHORT_TEXT_MAX} characters or fewer.` : null
    case 'link':
      return /^https?:\/\/\S+\.\S+$/i.test(text) ? null : 'Enter a full link, starting with https:// or http://.'
    case 'date':
      return /^\d{4}-\d{2}-\d{2}$/.test(text) && text >= DATE_MIN && text <= DATE_MAX
        ? null
        : 'Enter a date between 1900 and 2100.'
    default: {
      const chosen = q.type === 'checkbox' ? selectedOptions(answer) : [answer]
      return chosen.every((c) => q.options.includes(c)) ? null : 'The options have changed, so please answer again.'
    }
  }
}

export const answerIsValid = (q: AnswerRules, answer: string): boolean => answerProblem(q, answer) === null

/** What is wrong with these answers, by the field each is on the form, or null when they are ready. */
export function answersProblem(
  questions: (AnswerRules & Pick<Question, 'id' | 'key' | 'prompt'>)[],
  responses: Record<string, string>,
): FormProblem | null {
  const wrong = questions.flatMap((q) => {
    const message = answerProblem(q, responses[q.id] ?? '')
    return message ? [{ q, message }] : []
  })
  const problem = allOf(Object.fromEntries(wrong.map(({ q, message }) => [`q:${q.key}`, message])))
  if (!problem || wrong.length > 1) return problem
  // Away from its question, the message has to say which one it means.
  const { prompt } = wrong[0].q
  const name = prompt.length > 80 ? `${prompt.slice(0, 80).trimEnd()}\u2026` : prompt
  return { ...problem, message: `\u201c${name}\u201d: ${problem.message}` }
}

/** Whether the name-blocked resume is the resume itself, name and all. */
export const sameResumeTwice = (form: Pick<ApplicationFormState, 'resume_hash' | 'name_blocked_resume_hash'>) =>
  Boolean(form.resume_hash) && form.resume_hash === form.name_blocked_resume_hash

/** Which of a step's files are still needed, or null when it has them all. */
export function filesProblem(
  form: Pick<ApplicationFormState, 'resume_filename' | 'name_blocked_resume_filename' | 'headshot_filename'>,
  fields: string[],
): FormProblem | null {
  const missing = ([
    ['resume', 'resume'],
    ['name_blocked_resume', 'name-blocked resume'],
    ['headshot', 'headshot photo'],
  ] as const).filter(([kind]) => fields.includes(kind) && !form[`${kind}_filename`])
  if (missing.length === 0) return null
  return {
    message: `Please upload: ${missing.map(([, label]) => label).join(', ')}.`,
    fields: Object.fromEntries(missing.map(([kind, label]) => [kind, `Please upload your ${label}.`])),
  }
}
