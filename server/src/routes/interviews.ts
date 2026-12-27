import { Hono } from 'hono'
import type { AppContext } from '../types'
import {
  CycleQuerySchema,
  InterviewBookingSchema,
  InterviewOpenSchema,
  InterviewSlotsSchema,
  InterviewerLimitsSchema,
  InterviewerSchema,
  MyInterviewSchema,
} from '../types'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { readBody, readQuery } from '../lib/http'
import {
  addInterviewSlots,
  bookedInterviews,
  deleteInterviewSlot,
  interviewSchedule,
  myInterview,
  setInterviewBooking,
  setInterviewer,
  setInterviewerLimits,
  setInterviewsOpen,
  setMyInterview,
} from '../data/interviews'

const router = new Hono<AppContext>()

router.use('*', authMiddleware, actorMiddleware)

/** GET /api/interviews?cycle_id — times, bookings and who has yet to book (admin). */
router.get('/', async (c) => {
  const [q, err] = readQuery(c, CycleQuerySchema)
  if (err) return err
  return c.json(await interviewSchedule(c.env, c.get('actor'), q.cycle_id))
})

/** POST /api/interviews/slots — add times (admin). */
router.post('/slots', async (c) => {
  const [payload, err] = await readBody(c, InterviewSlotsSchema)
  if (err) return err
  await addInterviewSlots(c.env, c.get('actor'), payload)
  return c.body(null, 204)
})

/** DELETE /api/interviews/slots/:id — delete a time nobody has booked (admin). */
router.delete('/slots/:id{[0-9a-fA-F-]{36}}', async (c) => {
  await deleteInterviewSlot(c.env, c.get('actor'), c.req.param('id'))
  return c.body(null, 204)
})

/** PUT /api/interviews/open — open or close sign-up to applicants (admin). */
router.put('/open', async (c) => {
  const [payload, err] = await readBody(c, InterviewOpenSchema)
  if (err) return err
  await setInterviewsOpen(c.env, c.get('actor'), payload.cycle_id, payload.open)
  return c.body(null, 204)
})

/** PUT /api/interviews/booking — book, move or cancel for an applicant (admin). */
router.put('/booking', async (c) => {
  const [payload, err] = await readBody(c, InterviewBookingSchema)
  if (err) return err
  await setInterviewBooking(c.env, c.get('actor'), payload.application_id, payload.slot_id)
  return c.body(null, 204)
})

/** GET /api/interviews/booked?cycle_id — booked interviews and who is on them (staff). */
router.get('/booked', async (c) => {
  const [q, err] = readQuery(c, CycleQuerySchema)
  if (err) return err
  return c.json(await bookedInterviews(c.env, c.get('actor'), q.cycle_id))
})

/** PUT /api/interviews/interviewers — pick up or drop an interview; admins, for anyone. */
router.put('/interviewers', async (c) => {
  const [payload, err] = await readBody(c, InterviewerSchema)
  if (err) return err
  await setInterviewer(c.env, c.get('actor'), payload)
  return c.body(null, 204)
})

/** PUT /api/interviews/limits — fewest and most interviewers per interview (admin). */
router.put('/limits', async (c) => {
  const [payload, err] = await readBody(c, InterviewerLimitsSchema)
  if (err) return err
  await setInterviewerLimits(c.env, c.get('actor'), payload)
  return c.body(null, 204)
})

/** GET /api/interviews/mine?cycle_id — the caller's own interview and the free times. */
router.get('/mine', async (c) => {
  const [q, err] = readQuery(c, CycleQuerySchema)
  if (err) return err
  return c.json(await myInterview(c.env, c.get('actor'), q.cycle_id))
})

/** PUT /api/interviews/mine — book, move or cancel the caller's own interview. */
router.put('/mine', async (c) => {
  const [payload, err] = await readBody(c, MyInterviewSchema)
  if (err) return err
  await setMyInterview(c.env, c.get('actor'), payload.cycle_id, payload.slot_id)
  return c.body(null, 204)
})

export default router
