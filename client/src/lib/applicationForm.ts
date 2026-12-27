import type { Question } from '../api/applications'
import type { Cycle } from '../types'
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
