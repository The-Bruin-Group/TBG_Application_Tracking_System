/**
 * The search box every list of applicants offers: name, email or major, any
 * case, ignoring stray spaces. An empty query matches everyone. Email and major
 * may be missing, since not every payload that reaches a list carries them.
 */
export function matchesPerson(
  person: { full_name: string; email?: string | null; major?: string | null },
  query: string,
): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return [person.full_name, person.email, person.major].some((text) => text?.toLowerCase().includes(q))
}
