import { Hono } from 'hono'
import type { AppContext } from '../types'
import { authMiddleware } from '../middleware/auth'
import { costlyLimit } from '../middleware/rateLimit'
import { notFound } from '../authz/errors'
import { findOwnProfile } from '../data/users'
import { updateOwnName } from '../data/team'
import { actorMiddleware } from '../authz/actor'
import { readBody } from '../lib/http'
import { AvatarExtSchema, NameSchema } from '../types'
import { avatarUploadUrl, removeOwnAvatar, setOwnAvatar } from '../data/avatars'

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

/** POST /api/me/avatar/upload-url — a URL to upload your own photo to (staff). */
router.post('/avatar/upload-url', authMiddleware, costlyLimit, actorMiddleware, async (c) => {
  const [payload, err] = await readBody(c, AvatarExtSchema)
  if (err) return err
  return c.json(await avatarUploadUrl(c.env, c.get('actor'), payload.ext))
})

/** PUT /api/me/avatar — use the photo you just uploaded (staff). */
router.put('/avatar', authMiddleware, actorMiddleware, async (c) => {
  const [payload, err] = await readBody(c, AvatarExtSchema)
  if (err) return err
  return c.json(await setOwnAvatar(c.env, c.get('actor'), payload.ext))
})

/** DELETE /api/me/avatar — clear your photo (staff). */
router.delete('/avatar', authMiddleware, actorMiddleware, async (c) => {
  await removeOwnAvatar(c.env, c.get('actor'))
  return c.body(null, 204)
})

/** PATCH /api/me/name — correct your own name (staff). */
router.patch('/name', authMiddleware, actorMiddleware, async (c) => {
  const [payload, err] = await readBody(c, NameSchema)
  if (err) return err
  await updateOwnName(c.env, c.get('actor'), payload.first_name, payload.last_name)
  return c.body(null, 204)
})

export default router
