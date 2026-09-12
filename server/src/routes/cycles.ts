import { Hono } from 'hono'
import type { AppContext } from '../types'
import { CycleCreateSchema, CycleUpdateSchema } from '../types'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { readBody } from '../lib/http'
import {
  activateCycle,
  closeCycle,
  createCycle,
  deleteCycle,
  listCycles,
  updateCycleRound,
} from '../data/cycles'
import { listQuestions } from '../data/questions'

const router = new Hono<AppContext>()

router.use('*', authMiddleware, actorMiddleware)

/** GET /api/cycles — every cycle, newest first (anyone signed in). */
router.get('/', async (c) => c.json(await listCycles(c.env, c.get('actor'))))

/** GET /api/cycles/:id/questions — the cycle's application questions (anyone signed in). */
router.get('/:id/questions', async (c) => c.json(await listQuestions(c.env, c.get('actor'), c.req.param('id'))))

/** POST /api/cycles — create a cycle (admin). Answers with the new id. */
router.post('/', async (c) => {
  const [payload, err] = await readBody(c, CycleCreateSchema)
  if (err) return err
  return c.json(await createCycle(c.env, c.get('actor'), payload), 201)
})

/** PATCH /api/cycles/:id — move the round or phase (admin). */
router.patch('/:id', async (c) => {
  const [payload, err] = await readBody(c, CycleUpdateSchema)
  if (err) return err
  await updateCycleRound(c.env, c.get('actor'), c.req.param('id'), payload)
  return c.body(null, 204)
})

/** POST /api/cycles/:id/activate — make this the live cycle (admin). */
router.post('/:id/activate', async (c) => {
  await activateCycle(c.env, c.get('actor'), c.req.param('id'))
  return c.body(null, 204)
})

/** POST /api/cycles/:id/close — end the live cycle (admin). */
router.post('/:id/close', async (c) => {
  await closeCycle(c.env, c.get('actor'), c.req.param('id'))
  return c.body(null, 204)
})

/** DELETE /api/cycles/:id — delete a closed cycle and its files (admin). */
router.delete('/:id', async (c) => c.json(await deleteCycle(c.env, c.get('actor'), c.req.param('id'))))

export default router
