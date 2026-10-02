import { Hono } from 'hono'
import type { AppContext } from '../types'
import { NameSchema, SignedUrlsSchema, TeamQuerySchema, TeamSetRoleSchema, TeamUserSearchSchema } from '../types'
import { signAvatarUrls } from '../data/avatars'
import { z } from 'zod'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { notFound } from '../authz/errors'
import { readBody, readQuery } from '../lib/http'
import { listTeamMembers, searchPromotableUsers, setStaffRole, setUserName } from '../data/team'
import { listStaffUsers } from '../data/applicants'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)
router.use('*', actorMiddleware)

/** GET /api/team/members?cycle_id&stage — staff with their grading load (staff). */
router.get('/members', async (c) => {
  const [q, err] = readQuery(c, TeamQuerySchema)
  if (err) return err
  return c.json(await listTeamMembers(c.env, c.get('actor'), q.cycle_id, q.stage))
})

/** GET /api/team/staff — staff ids, names and roles, for resolving reviewers (staff). */
router.get('/staff', async (c) => c.json(await listStaffUsers(c.env, c.get('actor'))))

/** POST /api/team/avatars/signed-urls — colleagues' photos (staff). */
router.post('/avatars/signed-urls', async (c) => {
  const [payload, err] = await readBody(c, SignedUrlsSchema)
  if (err) return err
  return c.json(await signAvatarUrls(c.env, c.get('actor'), payload.paths))
})

/** GET /api/team/users/search?q= — applicants an admin can promote to staff (admin). */
router.get('/users/search', async (c) => {
  const [q, err] = readQuery(c, TeamUserSearchSchema)
  if (err) return err
  return c.json(await searchPromotableUsers(c.env, c.get('actor'), q.q))
})

/** PATCH /api/team/users/:id/name — correct someone's name (admin). */
router.patch('/users/:id/name', async (c) => {
  const [payload, err] = await readBody(c, NameSchema)
  if (err) return err
  await setUserName(c.env, c.get('actor'), c.req.param('id'), payload.first_name, payload.last_name)
  return c.body(null, 204)
})

/**
 * PATCH /api/team/roles/:userId: Set role (admin only).
 */
router.patch('/roles/:userId', async (c) => {
  const userId = c.req.param('userId')
  // A malformed id names no user; answer as for a missing one.
  if (!z.string().uuid().safeParse(userId).success) throw notFound('user not found')

  const [payload, err] = await readBody(c, TeamSetRoleSchema)
  if (err) return err

  await setStaffRole(c.env, c.get('actor'), userId, payload.role)
  return c.body(null, 204)
})

export default router
