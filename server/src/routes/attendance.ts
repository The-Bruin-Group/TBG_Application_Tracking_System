import { Hono } from 'hono'
import type { AppContext } from '../types'
import { AttendanceCheckInSchema, AttendanceUndoSchema } from '../types'
import { authMiddleware, getDbUserRole } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)

/**
 * POST /api/attendance: Check in applicant.
 */
router.post('/', async (c) => {
  const user = c.get('user')
  const token = c.get('token')
  const supabase = getSupabaseClient(c.env, token)

  const role = await getDbUserRole(c)
  if (role !== 'admin' && role !== 'member') {
    return c.json({ detail: 'staff only' }, 403)
  }

  let rawBody: unknown
  try {
    rawBody = await c.req.json()
  } catch {
    return c.json({ detail: 'Invalid JSON body' }, 422)
  }

  const parseResult = AttendanceCheckInSchema.safeParse(rawBody)
  if (!parseResult.success) {
    return c.json({ detail: parseResult.error.issues }, 422)
  }

  const payload = parseResult.data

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
 * DELETE /api/attendance: Undo check in.
 */
router.delete('/', async (c) => {
  const token = c.get('token')
  const supabase = getSupabaseClient(c.env, token)

  const role = await getDbUserRole(c)
  if (role !== 'admin' && role !== 'member') {
    return c.json({ detail: 'staff only' }, 403)
  }

  let rawBody: unknown
  try {
    rawBody = await c.req.json()
  } catch {
    return c.json({ detail: 'Invalid JSON body' }, 422)
  }

  const parseResult = AttendanceUndoSchema.safeParse(rawBody)
  if (!parseResult.success) {
    return c.json({ detail: parseResult.error.issues }, 422)
  }

  const payload = parseResult.data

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
