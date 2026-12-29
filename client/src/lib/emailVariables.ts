/** What a decision email can fill in, as the Emails page lists it. The server has the same names. */
export const EMAIL_VARIABLES = [
  { tag: '{{first_name}}', desc: "Applicant's first name" },
  { tag: '{{last_name}}', desc: "Applicant's last name" },
  { tag: '{{full_name}}', desc: "Applicant's full name" },
  { tag: '{{stage}}', desc: 'Current Stage (e.g. "Coffee Chat")' },
  { tag: '{{status}}', desc: 'Decision Status (e.g. "Accepted")' },
  { tag: '{{cycle_name}}', desc: 'Current Recruitment Cycle' },
]

/**
 * Anything in double braces that would reach an applicant as typed: a misspelt
 * variable, or one missing a brace. The server refuses to send these too.
 */
export function unknownVariables(...texts: string[]): string[] {
  const found = texts.flatMap((text) => text.match(/\{\{.*?(?:\}\}|$)|\{?\w+\s*\}\}/gm) ?? [])
  const known = (tag: string) => EMAIL_VARIABLES.some((v) => v.tag === tag.replace(/^\{\{\s+|\s+\}\}$/g, (m) => m.trim()))
  return [...new Set(found.filter((tag) => !known(tag)).map((tag) => tag.replace(/<[^>]*>/g, '').slice(0, 60)))]
}
