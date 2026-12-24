import type { Question } from '../api/applications'
import type { Cycle } from '../types'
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
