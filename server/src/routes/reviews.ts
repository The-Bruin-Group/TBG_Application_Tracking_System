import { Hono } from 'hono'
import type { AppContext } from '../types'
import { ReviewSaveSchema } from '../types'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { readBody } from '../lib/http'
import { saveReview } from '../data/reviews'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)
router.use('*', actorMiddleware)

/**
 * PUT /api/reviews: save or submit the caller's own review. Who may, and when,
 * is decided in saveReview.
 */
router.put('/', async (c) => {
  const [payload, err] = await readBody(c, ReviewSaveSchema)
  if (err) return err

  return c.json(await saveReview(c.env, c.get('actor'), payload))
})

export default router
