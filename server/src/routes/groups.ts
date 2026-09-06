import { Hono } from 'hono'
import type { AppContext } from '../types'
import {
  ClaimGroupSchema,
  GenerateGroupsSchema,
  MoveGroupMemberSchema,
  ResetGroupsSchema,
} from '../types'
import {
  authMiddleware,
  requireAdminMiddleware,
  requireStaffMiddleware,
} from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'
import { readBody } from '../lib/http'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)

/**
 * POST /api/groups/generate: Generate interview groups (admin only).
 */
router.post('/generate', requireAdminMiddleware, async (c) => {
  const supabase = getSupabaseClient(c.env, c.get('token'))

  const [payload, err] = await readBody(c, GenerateGroupsSchema)
  if (err) return err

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
router.post('/claim', requireStaffMiddleware, async (c) => {
  const supabase = getSupabaseClient(c.env, c.get('token'))

  const [payload, err] = await readBody(c, ClaimGroupSchema)
  if (err) return err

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
router.post('/reset', requireAdminMiddleware, async (c) => {
  const supabase = getSupabaseClient(c.env, c.get('token'))

  const [payload, err] = await readBody(c, ResetGroupsSchema)
  if (err) return err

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

/**
 * POST /api/groups/move: Move one applicant into another group for the round,
 * or place an applicant who has no group yet (admin only). The surgical
 * alternative to /reset + /generate, which wipes the whole round.
 */
router.post('/move', requireAdminMiddleware, async (c) => {
  const supabase = getSupabaseClient(c.env, c.get('token'))

  const [payload, err] = await readBody(c, MoveGroupMemberSchema)
  if (err) return err

  const { data, error: rpcError } = await supabase.rpc('move_pnm_group_member', {
    p_application: payload.application_id,
    p_to_group: payload.to_group_id,
  })

  if (rpcError) {
    return c.json({ detail: rpcError.message }, 422)
  }

  const result = typeof data === 'string' ? JSON.parse(data) : data
  return c.json({
    moved: result?.moved ?? false,
    from_group_id: result?.from_group_id ?? null,
    to_group_id: String(result?.to_group_id || payload.to_group_id),
    to_group_pool: result?.to_group_pool ?? null,
    assignments_removed: result?.assignments_removed ?? 0,
    assignments_created: result?.assignments_created ?? 0,
  })
})

export default router
