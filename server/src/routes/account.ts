import { Hono } from 'hono'
import type { AppContext } from '../types'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { deleteOwnAccount } from '../data/account'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)
router.use('*', actorMiddleware)

/** DELETE /api/account: an applicant permanently deletes their own account. */
router.delete('/', async (c) => {
  await deleteOwnAccount(c.env, c.get('actor'))
  return c.body(null, 204)
})

export default router
