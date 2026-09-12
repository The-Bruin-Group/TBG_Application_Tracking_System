import { Hono } from 'hono'
import type { AppContext } from '../types'
import { authMiddleware } from '../middleware/auth'
import { notFound } from '../authz/errors'
import { findOwnProfile } from '../data/users'
import { updateOwnName } from '../data/team'
import { actorMiddleware } from '../authz/actor'
import { readBody } from '../lib/http'
import { NameSchema } from '../types'

const router = new Hono<AppContext>()

/**
 * GET /api/me — the signed-in user's profile row.
 *
 * Only authMiddleware, not actorMiddleware: the actor middleware refuses a
 * token with no users row, and right after signup that is a normal, brief
 * state the session retries through. 404 is the "not yet" it retries on.
 */
router.get('/', authMiddleware, async (c) => {
  const profile = await findOwnProfile(c.env, c.get('user').id)
  if (!profile) throw notFound('profile not found')
  return c.json(profile)
})

/** PATCH /api/me/name — correct your own name (staff). */
router.patch('/name', authMiddleware, actorMiddleware, async (c) => {
  const [payload, err] = await readBody(c, NameSchema)
  if (err) return err
  await updateOwnName(c.env, c.get('actor'), payload.first_name, payload.last_name)
  return c.body(null, 204)
})

export default router
