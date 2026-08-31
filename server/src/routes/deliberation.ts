import { Hono } from 'hono'
import type { AppContext } from '../types'
import {
  DeliberationAdvanceSchema,
  DeliberationResetSchema,
  DeliberationStatusSchema,
} from '../types'
import { authMiddleware, getDbUserRole } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)

/**
 * POST /api/deliberation/advance: Batch advance candidates (admin only).
 */
router.post('/advance', async (c) => {
  const token = c.get('token')
  const supabase = getSupabaseClient(c.env, token)

  const role = await getDbUserRole(c)
  if (role !== 'admin') {
    return c.json({ detail: 'admin only' }, 403)
  }

  let rawBody: unknown
  try {
    rawBody = await c.req.json()
  } catch {
    return c.json({ detail: 'Invalid JSON body' }, 422)
  }

  const parseResult = DeliberationAdvanceSchema.safeParse(rawBody)
  if (!parseResult.success) {
    return c.json({ detail: parseResult.error.issues }, 422)
  }

  const payload = parseResult.data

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
  const token = c.get('token')
  const supabase = getSupabaseClient(c.env, token)

  const role = await getDbUserRole(c)
  if (role !== 'admin') {
    return c.json({ detail: 'admin only' }, 403)
  }

  let rawBody: unknown
  try {
    rawBody = await c.req.json()
  } catch {
    return c.json({ detail: 'Invalid JSON body' }, 422)
  }

  const parseResult = DeliberationStatusSchema.safeParse(rawBody)
  if (!parseResult.success) {
    return c.json({ detail: parseResult.error.issues }, 422)
  }

  const payload = parseResult.data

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
  const token = c.get('token')
  const supabase = getSupabaseClient(c.env, token)

  const role = await getDbUserRole(c)
  if (role !== 'admin') {
    return c.json({ detail: 'admin only' }, 403)
  }

  let rawBody: unknown
  try {
    rawBody = await c.req.json()
  } catch {
    return c.json({ detail: 'Invalid JSON body' }, 422)
  }

  const parseResult = DeliberationResetSchema.safeParse(rawBody)
  if (!parseResult.success) {
    return c.json({ detail: parseResult.error.issues }, 422)
  }

  const payload = parseResult.data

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
