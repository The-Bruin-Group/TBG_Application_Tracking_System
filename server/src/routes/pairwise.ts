import { Hono } from 'hono'
import type { AppContext } from '../types'
import { PairwiseAssignmentsSchema, PairwiseRebalanceSchema, PairwiseSubmitSchema } from '../types'
import {
  authMiddleware,
  getDbUserRole,
  requireAdminMiddleware,
} from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'
import { readBody } from '../lib/http'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)

/**
 * POST /api/pairwise/assignments: Admin bulk insert assignments.
 */
router.post('/assignments', requireAdminMiddleware, async (c) => {
  const supabase = getSupabaseClient(c.env, c.get('token'))

  const [payload, err] = await readBody(c, PairwiseAssignmentsSchema)
  if (err) return err

  const { assignments } = payload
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
 * POST /api/pairwise/rebalance: Admin reassigns OPEN comparisons to level
 * reviewer load. Each write is guarded by `submitted_at is null` so a stale
 * client can never move a completed judgment. The client's rebalancer guarantees
 * no target already holds the pair, so these updates can't collide with the
 * `unique (reviewer_id, application_a_id, application_b_id)` constraint. Safe to
 * re-run: rebalance recomputes from current state each time.
 */
router.post('/rebalance', requireAdminMiddleware, async (c) => {
  const supabase = getSupabaseClient(c.env, c.get('token'))

  const [payload, err] = await readBody(c, PairwiseRebalanceSchema)
  if (err) return err

  const { reassignments } = payload
  if (!reassignments || reassignments.length === 0) {
    return c.json({ success: true, moved: 0 })
  }

  // Group by target reviewer and issue one bulk UPDATE per distinct reviewer,
  // rather than one per comparison. Cloudflare Workers cap outbound subrequests
  // per invocation, and a large rebalance issuing one UPDATE per assignment
  // exceeds it ("Too many subrequests"). Distinct reviewers are few and bounded,
  // so this keeps the request count small regardless of how many comparisons
  // move. The `submitted_at IS NULL` guard still prevents moving a completed
  // judgment.
  const idsByReviewer = new Map<string, string[]>()
  for (const { id, reviewer_id } of reassignments) {
    const ids = idsByReviewer.get(reviewer_id)
    if (ids) ids.push(id)
    else idsByReviewer.set(reviewer_id, [id])
  }

  let moved = 0
  for (const [reviewer_id, ids] of idsByReviewer) {
    const { data, error } = await supabase
      .from('pairwise_comparisons')
      .update({ reviewer_id })
      .in('id', ids)
      .is('submitted_at', null)
      .select('id')
    if (error) {
      return c.json({ detail: error.message, moved }, 422)
    }
    moved += data?.length ?? 0
  }

  return c.json({ success: true, moved })
})

/**
 * POST /api/pairwise/comparisons/:id/submit: Submit comparison winner.
 *
 * Staff only, and — unless admin — only the reviewer the comparison is assigned
 * to. The role is needed for that owner check, so it stays inline here rather
 * than using requireStaffMiddleware.
 */
router.post('/comparisons/:id/submit', async (c) => {
  const compId = c.req.param('id')
  const user = c.get('user')
  const supabase = getSupabaseClient(c.env, c.get('token'))

  const role = await getDbUserRole(c)
  if (role !== 'admin' && role !== 'member') {
    return c.json({ detail: 'staff only' }, 403)
  }

  const [payload, err] = await readBody(c, PairwiseSubmitSchema)
  if (err) return err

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
