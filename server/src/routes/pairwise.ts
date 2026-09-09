import { Hono } from 'hono'
import type { AppContext } from '../types'
import {
  PairwiseAssignmentsSchema,
  PairwisePruneSchema,
  PairwiseReassignReviewerSchema,
  PairwiseRebalanceSchema,
  PairwiseSubmitSchema,
} from '../types'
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
 * reviewer load.
 *
 * The apply lives in `rebalance_pairwise_comparisons(jsonb)` (migration 054),
 * not here. Pre-filtering collisions in the Worker cannot be trusted at scale:
 * PostgREST caps reads at 1000 rows, so the "pairs this reviewer already holds"
 * set comes back truncated on any real cycle, collisions slip through, and the
 * bulk UPDATE then fails the whole batch on
 * `unique (reviewer_id, application_a_id, application_b_id)` — surfacing as a
 * 422 and moving nothing. The function applies the plan in one round trip with
 * no row cap, skipping (rather than failing on) a move that would collide, and
 * never touching a row with `submitted_at is not null`. SECURITY INVOKER, so the
 * caller's RLS still governs who may move another reviewer's comparison. Safe to
 * re-run: rebalance recomputes from current state each time.
 */
router.post('/rebalance', requireAdminMiddleware, async (c) => {
  const supabase = getSupabaseClient(c.env, c.get('token'))

  const [payload, err] = await readBody(c, PairwiseRebalanceSchema)
  if (err) return err

  const { reassignments } = payload
  if (!reassignments || reassignments.length === 0) {
    return c.json({ success: true, moved: 0, skipped: 0 })
  }

  const { data, error: rpcError } = await supabase.rpc('rebalance_pairwise_comparisons', {
    p_moves: reassignments.map((r) => ({ id: r.id, reviewer_id: r.reviewer_id })),
  })

  if (rpcError) {
    return c.json({ detail: rpcError.message, moved: 0 }, 422)
  }

  const moved = typeof data === 'number' ? data : Number(data ?? 0)
  return c.json({ success: true, moved, skipped: reassignments.length - moved })
})

/**
 * POST /api/pairwise/prune: Admin safely removes unsubmitted surplus comparisons
 * exceeding target coverage. Guarded strictly by `submitted_at is null` so no
 * submitted judgment can ever be deleted.
 */
router.post('/prune', requireAdminMiddleware, async (c) => {
  const supabase = getSupabaseClient(c.env, c.get('token'))

  const [payload, err] = await readBody(c, PairwisePruneSchema)
  if (err) return err

  const { cycle_id, target_coverage } = payload

  let allRows: { id: string; application_a_id: string; application_b_id: string; reviewer_id: string; submitted_at: string | null }[] = []
  let from = 0
  const pageSize = 1000
  while (true) {
    const { data, error: fetchErr } = await supabase
      .from('pairwise_comparisons')
      .select('id, application_a_id, application_b_id, reviewer_id, submitted_at')
      .eq('cycle_id', cycle_id)
      .range(from, from + pageSize - 1)

    if (fetchErr) {
      return c.json({ detail: fetchErr.message }, 422)
    }
    if (!data || data.length === 0) break
    allRows.push(...data)
    if (data.length < pageSize) break
    from += pageSize
  }

  const comparisons = allRows
  const coverage = new Map<string, number>()
  for (const row of comparisons) {
    coverage.set(row.application_a_id, (coverage.get(row.application_a_id) ?? 0) + 1)
    coverage.set(row.application_b_id, (coverage.get(row.application_b_id) ?? 0) + 1)
  }

  const pruneIds: string[] = []
  const openRows = comparisons.filter((r) => r.submitted_at === null)

  for (const r of openRows) {
    const covA = coverage.get(r.application_a_id) ?? 0
    const covB = coverage.get(r.application_b_id) ?? 0

    // Strict Invariant: Only prune if BOTH candidates have surplus coverage,
    // ensuring no candidate is ever dropped below target_coverage.
    if (covA > target_coverage && covB > target_coverage) {
      pruneIds.push(r.id)
      coverage.set(r.application_a_id, covA - 1)
      coverage.set(r.application_b_id, covB - 1)
    }
  }

  if (pruneIds.length === 0) {
    return c.json({ success: true, pruned: 0 })
  }

  // Delete in chunks of 100 to prevent PostgREST URL length limits
  for (let i = 0; i < pruneIds.length; i += 100) {
    const chunk = pruneIds.slice(i, i + 100)
    const { error: delErr } = await supabase
      .from('pairwise_comparisons')
      .delete()
      .in('id', chunk)
      .is('submitted_at', null)

    if (delErr) {
      return c.json({ detail: delErr.message }, 422)
    }
  }

  return c.json({ success: true, pruned: pruneIds.length })
})

/**
 * POST /api/pairwise/reassign-reviewer: Admin reassigns all unsubmitted comparisons
 * from one reviewer to a list of target active reviewers.
 */
router.post('/reassign-reviewer', requireAdminMiddleware, async (c) => {
  const supabase = getSupabaseClient(c.env, c.get('token'))

  const [payload, err] = await readBody(c, PairwiseReassignReviewerSchema)
  if (err) return err

  const { cycle_id, from_reviewer_id, target_reviewer_ids } = payload

  // Fetch all cycle comparisons via pagination to prevent 1,000-row silent truncation
  let allRows: { id: string; reviewer_id: string; application_a_id: string; application_b_id: string; submitted_at: string | null }[] = []
  let from = 0
  const pageSize = 1000
  while (true) {
    const { data, error: fetchErr } = await supabase
      .from('pairwise_comparisons')
      .select('id, reviewer_id, application_a_id, application_b_id, submitted_at')
      .eq('cycle_id', cycle_id)
      .range(from, from + pageSize - 1)

    if (fetchErr) {
      return c.json({ detail: fetchErr.message }, 422)
    }
    if (!data || data.length === 0) break
    allRows.push(...data)
    if (data.length < pageSize) break
    from += pageSize
  }

  const comparisons = allRows
  const heldPairs = new Set<string>()
  const targetLoads = new Map<string, number>(target_reviewer_ids.map((id) => [id, 0]))

  for (const r of comparisons) {
    const [first, second] =
      r.application_a_id < r.application_b_id
        ? [r.application_a_id, r.application_b_id]
        : [r.application_b_id, r.application_a_id]
    heldPairs.add(`${r.reviewer_id}__${first}__${second}`)
    if (targetLoads.has(r.reviewer_id)) {
      targetLoads.set(r.reviewer_id, (targetLoads.get(r.reviewer_id) ?? 0) + 1)
    }
  }

  const openRows = comparisons.filter(
    (r) => r.reviewer_id === from_reviewer_id && r.submitted_at === null,
  )

  const idsByTarget = new Map<string, string[]>()
  let moved = 0

  for (const row of openRows) {
    const [first, second] =
      row.application_a_id < row.application_b_id
        ? [row.application_a_id, row.application_b_id]
        : [row.application_b_id, row.application_a_id]

    // O(R) linear scan to find target reviewer with lightest load who doesn't hold this pair
    let recipient: string | undefined
    let minLoad = Infinity
    for (const t of target_reviewer_ids) {
      if (heldPairs.has(`${t}__${first}__${second}`)) continue
      const load = targetLoads.get(t) ?? 0
      if (load < minLoad) {
        minLoad = load
        recipient = t
      }
    }

    if (recipient) {
      heldPairs.add(`${recipient}__${first}__${second}`)
      targetLoads.set(recipient, (targetLoads.get(recipient) ?? 0) + 1)
      const list = idsByTarget.get(recipient) ?? []
      list.push(row.id)
      idsByTarget.set(recipient, list)
    }
  }

  for (const [targetId, ids] of idsByTarget.entries()) {
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100)
      const { data, error } = await supabase
        .from('pairwise_comparisons')
        .update({ reviewer_id: targetId })
        .in('id', chunk)
        .is('submitted_at', null)
        .select('id')

      if (!error) {
        moved += data?.length ?? 0
      }
    }
  }

  return c.json({ success: true, moved, totalOpen: openRows.length })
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
