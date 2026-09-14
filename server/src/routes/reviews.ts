import { Hono } from 'hono'
import type { AppContext } from '../types'
import { GradingQueueQuerySchema, ReviewSaveSchema, StageQuerySchema } from '../types'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { readBody, readQuery } from '../lib/http'
import { saveReview } from '../data/reviews'
import { gradingQueue, myReviews } from '../data/grading'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)
router.use('*', actorMiddleware)

/** GET /api/reviews/queue?cycle_id&stage&group_id — the caller's grading queue (staff). */
router.get('/queue', async (c) => {
  const [query, err] = readQuery(c, GradingQueueQuerySchema)
  if (err) return err
  return c.json(await gradingQueue(c.env, c.get('actor'), query))
})

/** GET /api/reviews/mine?stage — the caller's own reviews (staff). */
router.get('/mine', async (c) => {
  const [query, err] = readQuery(c, StageQuerySchema)
  if (err) return err
  return c.json(await myReviews(c.env, c.get('actor'), query.stage))
})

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
