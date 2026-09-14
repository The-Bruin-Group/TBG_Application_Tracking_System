import type { MiddlewareHandler } from 'hono'
import type { AppContext, Bindings, Role } from '../types'
import { findActorRow } from '../data/users'
import { forbidden, unauthorized } from './errors'

/**
 * Who is making this request, as authorization sees it.
 *
 * `isActive` travels with the role on purpose: every staff check has to ask
 * both, exactly as current_role_is()/is_staff() did in SQL, so a deactivated
 * admin is not an admin.
 */
export interface Actor {
  id: string
  role: Role
  isActive: boolean
}

/**
 * Per-isolate cache of actors, 15 seconds.
 *
 * A grader clicking through pairwise comparisons would otherwise pay one extra
 * database round trip per click just to be recognized. The cost is that a role
 * change or deactivation takes effect within 15 seconds instead of on the very
 * next request — still far tighter than the hour a JWT claim would give. Nulls
 * are not cached: handle_new_user writes the users row inside the signup
 * transaction, so a miss is an anomaly worth re-checking, not a steady state.
 */
const ACTOR_TTL_MS = 15_000
const cache = new Map<string, { actor: Actor; at: number }>()

export async function loadActor(env: Bindings, userId: string, now = Date.now()): Promise<Actor | null> {
  const hit = cache.get(userId)
  if (hit && now - hit.at < ACTOR_TTL_MS) return hit.actor

  const row = await findActorRow(env, userId)
  if (!row) {
    cache.delete(userId)
    return null
  }

  const actor: Actor = { id: row.id, role: row.role, isActive: row.is_active }
  cache.set(userId, { actor, at: now })
  if (cache.size > 1000) evictExpired(now)
  return actor
}

/** Drop a cached actor, e.g. right after changing that user's role. Same isolate only. */
export function forgetActor(userId: string): void {
  cache.delete(userId)
}

/** Test hook: start each case with an empty cache. */
export function clearActorCache(): void {
  cache.clear()
}

function evictExpired(now: number): void {
  for (const [id, entry] of cache) {
    if (now - entry.at >= ACTOR_TTL_MS) cache.delete(id)
  }
}

/**
 * Resolve the actor for an authenticated request and put it on the context.
 * Mount after authMiddleware. A verified token with no users row is refused
 * rather than treated as an applicant.
 */
export const actorMiddleware: MiddlewareHandler<AppContext> = async (c, next) => {
  const user = c.get('user')
  if (!user?.id) throw unauthorized()

  const actor = await loadActor(c.env, user.id)
  if (!actor) throw forbidden('account not found')

  c.set('actor', actor)
  await next()
}
