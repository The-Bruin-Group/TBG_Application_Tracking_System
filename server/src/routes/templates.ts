import { Hono } from 'hono'
import { z } from 'zod'
import type { AppContext } from '../types'
import { EmailTemplateSchema } from '../types'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { HttpError, notFound } from '../authz/errors'
import { readBody } from '../lib/http'
import { saveTemplate, templatesForCycle } from '../data/templates'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)
router.use('*', actorMiddleware)

/**
 * `global` names the cycle-independent defaults; anything else must be a cycle
 * id. A malformed one names no cycle, so it is a 404 rather than a Postgres
 * uuid-cast error surfacing as a 500.
 */
function cycleParam(raw: string): string | null {
  if (raw === 'global') return null
  if (!z.string().uuid().safeParse(raw).success) throw notFound('cycle not found')
  return raw
}

/** GET /api/templates/:cycleId — the template in use for each type, for a cycle or `global`. Admin only. */
router.get('/:cycleId', async (c) => {
  const cycleId = cycleParam(c.req.param('cycleId'))
  return c.json([...(await templatesForCycle(c.env, c.get('actor'), cycleId)).values()])
})

/** PUT /api/templates/:cycleId/:type — create or replace one template. Admin only. */
router.put('/:cycleId/:type', async (c) => {
  const cycleId = cycleParam(c.req.param('cycleId'))
  const type = c.req.param('type')
  if (type.length === 0 || type.length > 100) throw new HttpError(422, 'invalid template type')

  const [payload, err] = await readBody(c, EmailTemplateSchema)
  if (err) return err

  return c.json(await saveTemplate(c.env, c.get('actor'), cycleId, type, payload))
})

export default router
