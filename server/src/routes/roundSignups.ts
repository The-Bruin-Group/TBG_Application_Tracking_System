import { Hono } from 'hono'
import type { AppContext } from '../types'
import { CycleQuerySchema, RoundSignupSchema } from '../types'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { readBody, readQuery } from '../lib/http'
import { listRoundSignups, setRoundSignup } from '../data/roundSignups'

const router = new Hono<AppContext>()

router.use('*', authMiddleware, actorMiddleware)

/** GET /api/round-signups?cycle_id — who is signed up for each round (staff). */
router.get('/', async (c) => {
  const [q, err] = readQuery(c, CycleQuerySchema)
  if (err) return err
  return c.json(await listRoundSignups(c.env, c.get('actor'), q.cycle_id))
})

/** PUT /api/round-signups — sign yourself up or off; admins, anyone. */
router.put('/', async (c) => {
  const [payload, err] = await readBody(c, RoundSignupSchema)
  if (err) return err
  await setRoundSignup(c.env, c.get('actor'), payload)
  return c.body(null, 204)
})

export default router
