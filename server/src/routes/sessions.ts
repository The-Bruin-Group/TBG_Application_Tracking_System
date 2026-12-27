import { Hono } from 'hono'
import type { AppContext } from '../types'
import {
  CycleQuerySchema,
  MySessionSchema,
  SessionCreateSchema,
  SessionOpenSchema,
  SessionSignupSchema,
  SessionUpdateSchema,
  SessionsQuerySchema,
} from '../types'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { readBody, readQuery } from '../lib/http'
import {
  addSession,
  deleteSession,
  mySession,
  sessionSchedule,
  setMySession,
  setSessionSignup,
  setSessionsOpen,
  updateSession,
} from '../data/sessions'

const router = new Hono<AppContext>()

router.use('*', authMiddleware, actorMiddleware)

/** GET /api/sessions?cycle_id&stage — sessions, sign-ups and who has yet to pick (admin). */
router.get('/', async (c) => {
  const [q, err] = readQuery(c, SessionsQuerySchema)
  if (err) return err
  return c.json(await sessionSchedule(c.env, c.get('actor'), q.cycle_id, q.stage))
})

/** POST /api/sessions — add a session (admin). */
router.post('/', async (c) => {
  const [payload, err] = await readBody(c, SessionCreateSchema)
  if (err) return err
  await addSession(c.env, c.get('actor'), payload)
  return c.body(null, 204)
})

/** PATCH /api/sessions/:id — change its place or spots (admin). */
router.patch('/:id{[0-9a-fA-F-]{36}}', async (c) => {
  const [payload, err] = await readBody(c, SessionUpdateSchema)
  if (err) return err
  await updateSession(c.env, c.get('actor'), c.req.param('id'), payload)
  return c.body(null, 204)
})

/** DELETE /api/sessions/:id — delete a session nobody has picked (admin). */
router.delete('/:id{[0-9a-fA-F-]{36}}', async (c) => {
  await deleteSession(c.env, c.get('actor'), c.req.param('id'))
  return c.body(null, 204)
})

/** PUT /api/sessions/open — open or close sign-up for one kind of session (admin). */
router.put('/open', async (c) => {
  const [payload, err] = await readBody(c, SessionOpenSchema)
  if (err) return err
  await setSessionsOpen(c.env, c.get('actor'), payload)
  return c.body(null, 204)
})

/** PUT /api/sessions/signup — place, move or take out an applicant (admin). */
router.put('/signup', async (c) => {
  const [payload, err] = await readBody(c, SessionSignupSchema)
  if (err) return err
  await setSessionSignup(c.env, c.get('actor'), payload.application_id, payload.session_id)
  return c.body(null, 204)
})

/** GET /api/sessions/mine?cycle_id — the caller's own session and the ones they could pick. */
router.get('/mine', async (c) => {
  const [q, err] = readQuery(c, CycleQuerySchema)
  if (err) return err
  return c.json(await mySession(c.env, c.get('actor'), q.cycle_id))
})

/** PUT /api/sessions/mine — pick, change or drop the caller's own session. */
router.put('/mine', async (c) => {
  const [payload, err] = await readBody(c, MySessionSchema)
  if (err) return err
  await setMySession(c.env, c.get('actor'), payload.cycle_id, payload.session_id)
  return c.body(null, 204)
})

export default router
