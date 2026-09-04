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

  // Apply defensively against LIVE state rather than trusting the client's plan.
  // The client computes the reassignment plan from a snapshot; by the time it
  // reaches here the DB may have drifted (a concurrent generate/rebalance, or
  // rows already moved). A stale plan can propose giving a reviewer a pair they
  // already hold, which trips `unique (reviewer_id, application_a_id,
  // application_b_id)` and — as a single failed statement — aborts the whole
  // batch, moving nothing. Instead we fetch the live rows, drop any move that
  // would collide (or whose row is already submitted/gone), apply only the safe
  // ones, and report how many moved vs. skipped. The feature degrades to
  // "moved fewer" instead of hard-failing.

  const targetIds = reassignments.map((r) => r.id)
  const wanted = new Map(reassignments.map((r) => [r.id, r.reviewer_id]))

  // Live rows being moved: their pair + current reviewer + submitted state.
  const { data: liveRows, error: liveErr } = await supabase
    .from('pairwise_comparisons')
    .select('id, reviewer_id, application_a_id, application_b_id, submitted_at')
    .in('id', targetIds)
  if (liveErr) {
    return c.json({ detail: liveErr.message, moved: 0 }, 422)
  }

  // Pairs each *target* reviewer already holds, so we can detect collisions
  // without a per-row query. Admin RLS lets this read across reviewers.
  const targetReviewers = [...new Set(reassignments.map((r) => r.reviewer_id))]
  const { data: heldRows, error: heldErr } = await supabase
    .from('pairwise_comparisons')
    .select('id, reviewer_id, application_a_id, application_b_id')
    .in('reviewer_id', targetReviewers)
  if (heldErr) {
    return c.json({ detail: heldErr.message, moved: 0 }, 422)
  }

  const heldKey = (reviewer: string, a: string, b: string) => `${reviewer}__${a}__${b}`
  // Seed with the live holdings, then add each accepted move so two moves in
  // this same batch can't both land the same (reviewer, pair).
  const taken = new Set<string>()
  for (const h of heldRows ?? []) {
    taken.add(heldKey(h.reviewer_id, h.application_a_id, h.application_b_id))
  }

  const idsByReviewer = new Map<string, string[]>()
  let skipped = 0
  for (const row of liveRows ?? []) {
    const to = wanted.get(row.id)!
    // Already submitted, or a no-op move — skip silently.
    if (row.submitted_at !== null || row.reviewer_id === to) {
      skipped++
      continue
    }
    const key = heldKey(to, row.application_a_id, row.application_b_id)
    if (taken.has(key)) {
      // Target reviewer already holds this pair (live or via an earlier accepted
      // move in this batch) — moving here would violate the unique constraint.
      skipped++
      continue
    }
    taken.add(key)
    const ids = idsByReviewer.get(to)
    if (ids) ids.push(row.id)
    else idsByReviewer.set(to, [row.id])
  }
  // Any requested id not present in liveRows (deleted since planning) is skipped.
  skipped += targetIds.length - (liveRows?.length ?? 0)

  // One bulk UPDATE per distinct target reviewer keeps the outbound subrequest
  // count small (bounded by reviewer count), well under the Worker cap.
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

  return c.json({ success: true, moved, skipped })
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
