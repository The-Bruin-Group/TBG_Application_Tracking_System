import { Hono } from 'hono'
import { z } from 'zod'
import type { AppContext } from '../types'
import { ReferralSaveSchema } from '../types'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { notFound } from '../authz/errors'
import { readBody } from '../lib/http'
import { deleteReferral, saveReferral } from '../data/referrals'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)
router.use('*', actorMiddleware)

/** PUT /api/referrals: save the caller's referral for one candidate. */
router.put('/', async (c) => {
  const [payload, err] = await readBody(c, ReferralSaveSchema)
  if (err) return err

  return c.json(await saveReferral(c.env, c.get('actor'), payload))
})

/** DELETE /api/referrals/:id: the author deletes their own, an admin any. */
router.delete('/:id', async (c) => {
  const id = c.req.param('id')
  // A malformed id names no referral; answer as for a missing one rather than
  // letting Postgres reject the uuid cast.
  if (!z.string().uuid().safeParse(id).success) throw notFound('referral not found')

  await deleteReferral(c.env, c.get('actor'), id)
  return c.body(null, 204)
})

export default router
