/** What a decision email can fill in, as the Emails page lists it. The server has the same names. */
export const EMAIL_VARIABLES = [
  { tag: '{{first_name}}', label: 'First name', desc: "Applicant's first name" },
  { tag: '{{last_name}}', label: 'Last name', desc: "Applicant's last name" },
  { tag: '{{full_name}}', label: 'Full name', desc: "Applicant's full name" },
  { tag: '{{stage}}', label: 'Round', desc: 'The round they are in (like "Coffee Chat")' },
  { tag: '{{status}}', label: 'Decision', desc: 'The decision (like "Accepted")' },
  { tag: '{{cycle_name}}', label: 'Cycle', desc: 'The recruitment cycle' },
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
