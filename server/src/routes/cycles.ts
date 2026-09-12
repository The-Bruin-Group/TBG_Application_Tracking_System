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
import { listQuestions, saveQuestions, updateFieldConfig } from '../data/questions'
import { roundCategories, rubricBands } from '../data/scoring'
import { readQuery } from '../lib/http'
import { FieldConfigSchema, QuestionsSaveSchema, StageQuerySchema } from '../types'

const router = new Hono<AppContext>()

router.use('*', authMiddleware, actorMiddleware)

/** GET /api/cycles — every cycle, newest first (anyone signed in). */
router.get('/', async (c) => c.json(await listCycles(c.env, c.get('actor'))))

/** GET /api/cycles/:id/questions — the cycle's application questions (anyone signed in). */
router.get('/:id/questions', async (c) => c.json(await listQuestions(c.env, c.get('actor'), c.req.param('id'))))

/** PUT /api/cycles/:id/questions — save the whole ordered question set (admin). */
router.put('/:id/questions', async (c) => {
  const [payload, err] = await readBody(c, QuestionsSaveSchema)
  if (err) return err
  return c.json(await saveQuestions(c.env, c.get('actor'), c.req.param('id'), payload.questions))
})

/** PUT /api/cycles/:id/field-config — replace the form's field configuration (admin). */
router.put('/:id/field-config', async (c) => {
  const [payload, err] = await readBody(c, FieldConfigSchema)
  if (err) return err
  await updateFieldConfig(c.env, c.get('actor'), c.req.param('id'), payload.config)
  return c.body(null, 204)
})

/** GET /api/cycles/:id/categories?stage — what each round scores (anyone signed in). */
router.get('/:id/categories', async (c) => {
  const [q, err] = readQuery(c, StageQuerySchema)
  if (err) return err
  return c.json(await roundCategories(c.env, c.get('actor'), c.req.param('id'), q.stage))
})

/** GET /api/cycles/:id/rubric-bands?stage — what each 1-5 means (anyone signed in). */
router.get('/:id/rubric-bands', async (c) => {
  const [q, err] = readQuery(c, StageQuerySchema)
  if (err) return err
  return c.json(await rubricBands(c.env, c.get('actor'), c.req.param('id'), q.stage))
})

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
