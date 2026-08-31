import { Hono } from 'hono'
import type { AppContext } from '../types'
import {
  ClaimGroupSchema,
  GenerateGroupsSchema,
  ResetGroupsSchema,
} from '../types'
import { authMiddleware, getDbUserRole } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)

/**
 * POST /api/groups/generate: Generate interview groups (admin only).
 */
router.post('/generate', async (c) => {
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

  const parseResult = GenerateGroupsSchema.safeParse(rawBody)
  if (!parseResult.success) {
    return c.json({ detail: parseResult.error.issues }, 422)
  }

  const payload = parseResult.data

  const { data, error: rpcError } = await supabase.rpc('generate_pnm_groups', {
    p_cycle: payload.cycle_id,
    p_stage: payload.stage,
    p_size: payload.size,
  })

  if (rpcError) {
    return c.json({ detail: rpcError.message }, 422)
  }

  const result = typeof data === 'string' ? JSON.parse(data) : data
  return c.json({
    groups_created: result?.groups_created ?? 0,
    applicants_assigned: result?.applicants_assigned ?? 0,
  })
})

/**
 * POST /api/groups/claim: Claim reviewer group (staff only).
 */
router.post('/claim', async (c) => {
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

  const parseResult = ClaimGroupSchema.safeParse(rawBody)
  if (!parseResult.success) {
    return c.json({ detail: parseResult.error.issues }, 422)
  }

  const payload = parseResult.data

  const { data, error: rpcError } = await supabase.rpc('claim_pnm_group_reviews', {
    p_group: payload.group_id,
  })

  if (rpcError) {
    return c.json({ detail: rpcError.message }, 422)
  }

  const result = typeof data === 'string' ? JSON.parse(data) : data
  return c.json({
    group_id: String(result?.group_id || payload.group_id),
    stage: result?.stage,
    assignments_created: result?.assignments_created ?? 0,
  })
})

/**
 * POST /api/groups/reset: Reset groups (admin only).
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

  const parseResult = ResetGroupsSchema.safeParse(rawBody)
  if (!parseResult.success) {
    return c.json({ detail: parseResult.error.issues }, 422)
  }

  const payload = parseResult.data

  const { data, error: rpcError } = await supabase.rpc('reset_pnm_groups', {
    p_cycle: payload.cycle_id,
    p_stage: payload.stage,
  })

  if (rpcError) {
    return c.json({ detail: rpcError.message }, 422)
  }

  const result = typeof data === 'string' ? JSON.parse(data) : data
  return c.json({
    groups_removed: result?.groups_removed ?? 0,
  })
})

export default router
