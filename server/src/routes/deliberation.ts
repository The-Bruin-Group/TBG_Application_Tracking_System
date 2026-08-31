import { Hono } from 'hono'
import type { AppContext } from '../types'
import {
  DeliberationAdvanceSchema,
  DeliberationResetSchema,
  DeliberationStatusSchema,
} from '../types'
import { authMiddleware, requireAdminMiddleware } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'
import { readBody } from '../lib/http'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)
router.use('*', requireAdminMiddleware)

/**
 * POST /api/deliberation/advance: Batch advance candidates (admin only).
 */
router.post('/advance', async (c) => {
  const supabase = getSupabaseClient(c.env, c.get('token'))

  const [payload, err] = await readBody(c, DeliberationAdvanceSchema)
  if (err) return err

  const { error: rpcError } = await supabase.rpc('batch_advance_candidates', {
    p_app_ids: payload.app_ids,
    p_target_stage: payload.target_stage,
  })

  if (rpcError) {
    return c.json({ detail: rpcError.message }, 422)
  }

  return c.json({ success: true })
})

/**
 * POST /api/deliberation/status: Batch set candidate status (admin only).
 */
router.post('/status', async (c) => {
  const supabase = getSupabaseClient(c.env, c.get('token'))

  const [payload, err] = await readBody(c, DeliberationStatusSchema)
  if (err) return err

  const { error: rpcError } = await supabase.rpc('batch_set_candidate_status', {
    p_app_ids: payload.app_ids,
    p_status: payload.status,
    p_note: payload.note,
  })

  if (rpcError) {
    return c.json({ detail: rpcError.message }, 422)
  }

  return c.json({ success: true })
})

/**
 * POST /api/deliberation/reset: Reset candidate status (admin only).
 */
router.post('/reset', async (c) => {
  const supabase = getSupabaseClient(c.env, c.get('token'))

  const [payload, err] = await readBody(c, DeliberationResetSchema)
  if (err) return err

  const { error: rpcError } = await supabase.rpc('reset_candidate_stage_status', {
    p_app_id: payload.app_id,
    p_stage: payload.stage,
  })

  if (rpcError) {
    return c.json({ detail: rpcError.message }, 422)
  }

  return c.json({ success: true })
})

export default router
