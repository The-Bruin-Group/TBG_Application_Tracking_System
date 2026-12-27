/**
 * What counts as an answer to an application question. The form applies the same
 * rules as the applicant types (answerProblem in client/src/lib/applicationForm.ts).
 */
export interface AnswerRules {
  prompt: string
  type: string
  options: string[]
  is_required: boolean
  word_limit: number | null
}

export const SHORT_TEXT_MAX = 300
export const DATE_MIN = '1900-01-01'
export const DATE_MAX = '2100-12-31'

/** Same count as the form's: client/src/lib/wordCount.ts. */
export function countWords(text: string): number {
  const cleaned = text.normalize('NFC').replace(/[\u200B-\u200D\uFEFF]/g, '')
  return (cleaned.match(/[\p{L}\p{N}][\p{L}\p{N}'\u2019.-]*/gu) ?? []).length
}

/** What is wrong with an answer, in words for the applicant, or null. */
export function answerProblem(q: AnswerRules, answer: string): string | null {
  const text = answer.trim()
  if (!text) return q.is_required ? 'Please answer every required question.' : null
  switch (q.type) {
    case 'text':
      return q.word_limit && countWords(text) > q.word_limit
        ? `Your answer to "${q.prompt}" is over the ${q.word_limit}-word limit.`
        : null
    case 'short_text':
      return text.length > SHORT_TEXT_MAX ? `Your answer to "${q.prompt}" is too long.` : null
    case 'link':
      return /^https?:\/\/\S+\.\S+$/i.test(text) ? null : `Enter a full link, starting with https:// or http://, for "${q.prompt}".`
    case 'date':
      return /^\d{4}-\d{2}-\d{2}$/.test(text) && text >= DATE_MIN && text <= DATE_MAX
        ? null
        : `Enter a date between 1900 and 2100 for "${q.prompt}".`
    default: {
      // A checkbox answer is its options, one per line.
      const chosen = q.type === 'checkbox' ? answer.split('\n').filter(Boolean) : [answer]
      return chosen.every((c) => q.options.includes(c))
        ? null
        : `The options for "${q.prompt}" have changed; reload and answer it again.`
    }
  }
}
