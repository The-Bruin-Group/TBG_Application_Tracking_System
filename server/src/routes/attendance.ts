import { Hono } from 'hono'
import type { AppContext } from '../types'
import { AttendanceCheckInSchema, AttendanceUndoSchema } from '../types'
import { authMiddleware, requireStaffMiddleware } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'
import { readBody } from '../lib/http'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)
router.use('*', requireStaffMiddleware)

/**
 * POST /api/attendance: Check in applicant (staff only).
 */
router.post('/', async (c) => {
  const user = c.get('user')
  const supabase = getSupabaseClient(c.env, c.get('token'))

  const [payload, err] = await readBody(c, AttendanceCheckInSchema)
  if (err) return err

  const { error: upsertError } = await supabase
    .from('round_attendance')
    .upsert(
      {
        cycle_id: payload.cycle_id,
        application_id: payload.application_id,
        stage: payload.stage,
        checked_in_at: new Date().toISOString(),
        checked_in_by: user.id,
      },
      { onConflict: 'application_id,stage' }
    )

  if (upsertError) {
    return c.json({ detail: upsertError.message }, 422)
  }

  return c.body(null, 204)
})

/**
 * DELETE /api/attendance: Undo check in (staff only).
 */
router.delete('/', async (c) => {
  const supabase = getSupabaseClient(c.env, c.get('token'))

  const [payload, err] = await readBody(c, AttendanceUndoSchema)
  if (err) return err

  const { error: deleteError } = await supabase
    .from('round_attendance')
    .delete()
    .eq('application_id', payload.application_id)
    .eq('stage', payload.stage)

  if (deleteError) {
    return c.json({ detail: deleteError.message }, 422)
  }

  return c.body(null, 204)
})

export default router
