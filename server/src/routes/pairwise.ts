import { Hono } from 'hono'
import type { AppContext } from '../types'
import { PairwiseAssignmentsSchema, PairwiseSubmitSchema } from '../types'
import { authMiddleware, getDbUserRole } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)

/**
 * POST /api/pairwise/assignments: Admin bulk insert assignments.
 */
router.post('/assignments', async (c) => {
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

  const parseResult = PairwiseAssignmentsSchema.safeParse(rawBody)
  if (!parseResult.success) {
    return c.json({ detail: parseResult.error.issues }, 422)
  }

  const { assignments } = parseResult.data
  if (!assignments || assignments.length === 0) {
    return c.json({ success: true, inserted: 0 })
  }

  const rows = assignments.map((a) => {
    let appA = a.application_a_id
    let appB = a.application_b_id
    if (appA > appB) {
      const temp = appA
      appA = appB
      appB = temp
    }
    return {
      cycle_id: a.cycle_id,
      reviewer_id: a.reviewer_id,
      pool: a.pool,
      application_a_id: appA,
      application_b_id: appB,
    }
  })

  const { error: insertError } = await supabase
    .from('pairwise_comparisons')
    .upsert(rows, { onConflict: 'reviewer_id,application_a_id,application_b_id', ignoreDuplicates: true })

  if (insertError) {
    return c.json({ detail: insertError.message }, 422)
  }

  return c.json({ success: true, inserted: rows.length })
})

/**
 * POST /api/pairwise/comparisons/:id/submit: Submit comparison winner.
 */
router.post('/comparisons/:id/submit', async (c) => {
  const compId = c.req.param('id')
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

  const parseResult = PairwiseSubmitSchema.safeParse(rawBody)
  if (!parseResult.success) {
    return c.json({ detail: parseResult.error.issues }, 422)
  }

  const payload = parseResult.data

  // Fetch comparison under RLS
  const { data: current, error: fetchError } = await supabase
    .from('pairwise_comparisons')
    .select('id, reviewer_id, application_a_id, application_b_id')
    .eq('id', compId)
    .maybeSingle()

  if (fetchError || !current) {
    return c.json({ detail: 'Comparison not found' }, 404)
  }

  // Ensure caller is the assigned reviewer (or admin)
  if (role !== 'admin' && current.reviewer_id !== user.id) {
    return c.json({ detail: 'Only the assigned reviewer may submit this comparison' }, 403)
  }

  const pair = [current.application_a_id, current.application_b_id]
  if (!pair.includes(payload.winner_application_id)) {
    return c.json(
      { detail: 'winner must be one of the compared applications' },
      422
    )
  }

  const submittedAt = new Date().toISOString()
  const { error: updateError } = await supabase
    .from('pairwise_comparisons')
    .update({
      winner_application_id: payload.winner_application_id,
      reason_tags: payload.reason_tags || [],
      notes: payload.notes || '',
      submitted_at: submittedAt,
    })
    .eq('id', compId)

  if (updateError) {
    return c.json({ detail: updateError.message }, 422)
  }

  return c.json({
    id: compId,
    winner_application_id: payload.winner_application_id,
    submitted_at: submittedAt,
  })
})

export default router
