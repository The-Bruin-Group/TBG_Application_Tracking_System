import type { Context, MiddlewareHandler } from 'hono'
import type { AppContext } from '../types'

/**
 * Whether this person is under `limiter`'s limit. Counted per account, never per
 * address: a whole room shares one on campus Wi-Fi. The limits are in
 * wrangler.jsonc.
 *
 * With no limiter (tests), or one that fails, the answer is yes. This guards
 * against runaway scripts, and must not be what stops an event.
 */
export async function withinLimit(limiter: RateLimit | undefined, userId: string): Promise<boolean> {
  if (!limiter) return true
  try {
    return (await limiter.limit({ key: userId })).success
  } catch (err) {
    console.error('rate limit: unavailable —', err instanceof Error ? err.message : 'unknown')
    return true
  }
}

export function tooManyRequests(c: Context<AppContext>) {
  console.warn('rate limit: refused', c.req.method, c.req.path, c.get('user').id)
  c.header('Retry-After', '60')
  return c.json({ detail: 'Too many requests. Wait a minute, then try again.' }, 429)
}

/** A tighter limit for what costs money or storage: sending email, uploading files. After authMiddleware. */
export const costlyLimit: MiddlewareHandler<AppContext> = async (c, next) => {
  if (!(await withinLimit(c.env.COSTLY_LIMIT, c.get('user').id))) return tooManyRequests(c)
  await next()
}
