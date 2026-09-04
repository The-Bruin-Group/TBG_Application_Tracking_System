/**
 * Paginated reads for tables that can outgrow PostgREST's row cap.
 *
 * Supabase caps a single `select()` at `db-max-rows` (1000 by default). The cap
 * is silent: you get 1000 rows and no error, so any count, coverage figure, or
 * "what already exists" set derived from an unpaginated read is quietly wrong
 * once the table passes that size. A cycle holds thousands of pairwise
 * comparisons, so this is reachable in normal use, not a theoretical limit.
 *
 * Migration 054 solved the same problem for the rebalance *apply* by moving it
 * into the database. These helpers cover the read side, for callers that still
 * need the whole set in memory.
 */

/** PostgREST's default `db-max-rows`. Page at exactly this size. */
const PAGE_SIZE = 1000

/**
 * Anything with a `.range()` that resolves to `{ data, error }` — i.e. a
 * Supabase query builder. Typed structurally so callers can pass a builder for
 * any table without this module knowing the schema.
 */
export interface RangeableQuery<T> {
  range(from: number, to: number): PromiseLike<{ data: T[] | null; error: { message: string } | null }>
}

/**
 * Read every row a query matches, one page at a time.
 *
 * `build` must return a FRESH builder on each call — Supabase builders are
 * single-use, so reusing one across pages throws. It must also impose a total
 * order on a unique column (`.order('id')` is the usual choice): without one,
 * PostgREST gives no stable row order between pages and rows can be repeated or
 * skipped at page boundaries.
 *
 *   const rows = await fetchAllRows(() =>
 *     supabase.from('pairwise_comparisons').select('id').eq('cycle_id', id).order('id'),
 *   )
 */
export async function fetchAllRows<T>(build: () => RangeableQuery<T>): Promise<T[]> {
  const all: T[] = []

  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await build().range(from, from + PAGE_SIZE - 1)
    if (error) throw new Error(error.message)

    const page = data ?? []
    all.push(...page)

    // A short page is the last page. A full one may or may not be, so ask again;
    // the extra round trip on an exact multiple is the cost of not guessing.
    if (page.length < PAGE_SIZE) break
  }

  return all
}
