import { Hono } from 'hono'
import type { AppContext } from '../types'
import { AttendanceCheckInSchema, AttendanceUndoSchema, CycleStageQuerySchema } from '../types'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { readBody, readQuery } from '../lib/http'
import { checkIn, listAttendance, undoCheckIn } from '../data/attendance'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)
router.use('*', actorMiddleware)

/** GET /api/attendance?cycle_id&stage — who has checked in to a round (staff). */
router.get('/', async (c) => {
  const [q, err] = readQuery(c, CycleStageQuerySchema)
  if (err) return err
  return c.json(await listAttendance(c.env, c.get('actor'), q.cycle_id, q.stage))
})

/** POST /api/attendance: check an applicant in for a round (admin only). */
router.post('/', async (c) => {
  const [payload, err] = await readBody(c, AttendanceCheckInSchema)
  if (err) return err

  await checkIn(c.env, c.get('actor'), payload)
  return c.body(null, 204)
})

/** DELETE /api/attendance: undo a check-in (admin only, idempotent). */
router.delete('/', async (c) => {
  const [payload, err] = await readBody(c, AttendanceUndoSchema)
  if (err) return err

  await undoCheckIn(c.env, c.get('actor'), payload)
  return c.body(null, 204)
})

export default router
