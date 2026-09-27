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

/**
 * Split `items` into runs of at most `size`. Every `in` filter over a list of
 * ids goes through this: 150 UUIDs is about 5.5 KB of URL, comfortably inside
 * what PostgREST and the gateway accept, where a whole cycle's worth is not.
 */
export function chunks<T>(items: readonly T[], size = 150): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/**
 * A nullable numeric column read back from PostgREST.
 *
 * `numeric` arrives as a string, so every read of one is coerced on the way
 * out. Since `applications.gpa` became nullable, a missing value arrives as
 * null -- and `Number(null)` is `0`, which for a GPA is not a missing value but
 * the worst possible real one. The null therefore has to be checked before the
 * coercion, never after it.
 */
export function numericOrNull(value: string | number | null | undefined): number | null {
  return value === null || value === undefined ? null : Number(value)
}
