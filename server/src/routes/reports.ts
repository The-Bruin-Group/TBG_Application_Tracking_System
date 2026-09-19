import { Hono } from 'hono'
import type { AppContext } from '../types'
import { CycleQuerySchema } from '../types'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { readQuery } from '../lib/http'
import { adminOverview } from '../data/overview'

/**
 * The admin's cycle-wide reports. Computed here so only the aggregates leave
 * the Worker.
 */
const router = new Hono<AppContext>()

router.use('*', authMiddleware, actorMiddleware)

/** GET /api/reports/overview?cycle_id — the admin home's funnel and attention items (admin). */
router.get('/overview', async (c) => {
  const [q, err] = readQuery(c, CycleQuerySchema)
  if (err) return err
  return c.json(await adminOverview(c.env, c.get('actor'), q.cycle_id))
})

export default router
