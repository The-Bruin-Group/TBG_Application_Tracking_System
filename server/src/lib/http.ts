import type { Context } from 'hono'
import type { z } from 'zod'

/**
 * Parse and validate a JSON request body against a Zod schema.
 *
 * Returns `[data, null]` on success or `[null, response]` on failure, where
 * `response` is a ready-to-return 422. Collapses the parse+safeParse boilerplate
 * every write route used to repeat:
 *
 *   const [payload, err] = await readBody(c, Schema)
 *   if (err) return err
 */
export async function readBody<S extends z.ZodTypeAny>(
  c: Context,
  schema: S
): Promise<[z.infer<S>, null] | [null, Response]> {
  let raw: unknown
  try {
    raw = await c.req.json()
  } catch {
    return [null, c.json({ detail: 'Invalid JSON body' }, 422)]
  }

  const result = schema.safeParse(raw)
  if (!result.success) {
    return [null, c.json({ detail: result.error.issues }, 422)]
  }

  return [result.data, null]
}

/**
 * Validate a request's query string against a Zod schema — readBody's
 * counterpart for GET routes. Empty parameters count as absent, so an optional
 * `?group_id=` sent blank does not fail a uuid check.
 */
export function readQuery<S extends z.ZodTypeAny>(
  c: Context,
  schema: S,
): [z.infer<S>, null] | [null, Response] {
  const raw = Object.fromEntries(Object.entries(c.req.query()).filter(([, v]) => v !== ''))
  const result = schema.safeParse(raw)
  if (!result.success) return [null, c.json({ detail: result.error.issues }, 422)]
  return [result.data, null]
}
