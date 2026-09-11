/**
 * Copy only the named keys that are actually present.
 *
 * Every write in data/ builds its payload through this with the route's list of
 * writable columns. Two properties matter:
 *
 *   - Columns not on the list never reach the database, whatever the request
 *     body carried. That is what replaces the column-protection triggers: a
 *     member's pairwise submit cannot touch reviewer_id because reviewer_id is
 *     not in its list.
 *   - Absent (undefined) keys are left out rather than sent as null, so an
 *     update changes only what the caller supplied and never blanks a column.
 */
export function pick<T extends object, K extends keyof T>(
  source: T,
  keys: readonly K[],
): Partial<Pick<T, K>> {
  const out: Partial<Pick<T, K>> = {}
  for (const key of keys) {
    if (source[key] !== undefined) out[key] = source[key]
  }
  return out
}
