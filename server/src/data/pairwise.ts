import type {
  Bindings,
  PairwiseAssignmentsPayload,
  PairwisePrunePayload,
  PairwiseReassignReviewerPayload,
  PairwiseRebalancePayload,
  PairwiseSubmitPayload,
} from '../types'
import type { Actor } from '../authz/actor'
import { HttpError, notFound } from '../authz/errors'
import { requirePhase, type RoundPhase } from '../authz/phase'
import { isAdmin, requireAdmin, requireStaff } from '../authz/policies'
import { serviceClient } from './client'

type Db = ReturnType<typeof serviceClient>

interface ComparisonRow {
  id: string
  reviewer_id: string
  application_a_id: string
  application_b_id: string
  submitted_at: string | null
}

/**
 * Every comparison in a cycle, in pages of 1000 (PostgREST's row cap).
 *
 * Kept from the old route for prune and reassign. Known limit: one Worker call
 * pages through the whole cycle here, then writes in chunks — on a very large
 * cycle that passes the free plan's 50-subrequest cap. Porting both algorithms
 * into SQL functions is the fix; tracked separately from this move.
 */
async function listCycleComparisons(db: Db, cycleId: string): Promise<ComparisonRow[]> {
  const rows: ComparisonRow[] = []
  const pageSize = 1000
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await db
      .from('pairwise_comparisons')
      .select('id, reviewer_id, application_a_id, application_b_id, submitted_at')
      .eq('cycle_id', cycleId)
      .range(from, from + pageSize - 1)
    if (error) throw new Error(`comparison list failed: ${error.message}`)
    if (!data || data.length === 0) break
    rows.push(...(data as ComparisonRow[]))
    if (data.length < pageSize) break
  }
  return rows
}

const sortedPair = (a: string, b: string): [string, string] => (a < b ? [a, b] : [b, a])

/**
 * Insert planned comparisons (admin only). Each pair is stored with the smaller
 * id first (the table's check), and a pair a reviewer already holds is skipped.
 */
export async function createAssignments(env: Bindings, actor: Actor, input: PairwiseAssignmentsPayload) {
  requireAdmin(actor)
  if (input.assignments.length === 0) return { success: true, inserted: 0 }

  const rows = input.assignments.map((a) => {
    const [first, second] = sortedPair(a.application_a_id, a.application_b_id)
    return {
      cycle_id: a.cycle_id,
      reviewer_id: a.reviewer_id,
      pool: a.pool,
      application_a_id: first,
      application_b_id: second,
    }
  })

  const { error } = await serviceClient(env)
    .from('pairwise_comparisons')
    .upsert(rows, { onConflict: 'reviewer_id,application_a_id,application_b_id', ignoreDuplicates: true })

  if (error) {
    if (error.code === '23503') throw new HttpError(422, 'an assignment names a reviewer, application or cycle that does not exist')
    throw new Error(`assignment insert failed: ${error.message}`)
  }
  return { success: true, inserted: rows.length }
}

/**
 * Apply a load-levelling plan (admin only). The work is
 * rebalance_pairwise_comparisons (migration 054): one round trip, skips a move
 * that would collide, never touches a submitted comparison.
 *
 * That function is SECURITY INVOKER and used to lean on the caller's RLS for
 * "who may move another reviewer's comparison". Under the service key there is
 * no RLS, so the admin check here is now the only gate.
 */
export async function rebalance(env: Bindings, actor: Actor, input: PairwiseRebalancePayload) {
  requireAdmin(actor)
  if (input.reassignments.length === 0) return { success: true, moved: 0, skipped: 0 }

  const { data, error } = await serviceClient(env).rpc('rebalance_pairwise_comparisons', {
    p_moves: input.reassignments.map((r) => ({ id: r.id, reviewer_id: r.reviewer_id })),
  })
  if (error) throw new Error(`rebalance failed: ${error.message}`)

  const moved = typeof data === 'number' ? data : Number(data ?? 0)
  return { success: true, moved, skipped: input.reassignments.length - moved }
}

/**
 * Remove open comparisons beyond the target coverage (admin only). A comparison
 * is pruned only when BOTH candidates have surplus coverage, so nobody drops
 * below the target, and only while unsubmitted — no judgment is ever deleted.
 */
export async function prune(env: Bindings, actor: Actor, input: PairwisePrunePayload) {
  requireAdmin(actor)
  const db = serviceClient(env)
  const comparisons = await listCycleComparisons(db, input.cycle_id)

  const coverage = new Map<string, number>()
  for (const row of comparisons) {
    coverage.set(row.application_a_id, (coverage.get(row.application_a_id) ?? 0) + 1)
    coverage.set(row.application_b_id, (coverage.get(row.application_b_id) ?? 0) + 1)
  }

  const pruneIds: string[] = []
  for (const r of comparisons) {
    if (r.submitted_at !== null) continue
    const covA = coverage.get(r.application_a_id) ?? 0
    const covB = coverage.get(r.application_b_id) ?? 0
    if (covA > input.target_coverage && covB > input.target_coverage) {
      pruneIds.push(r.id)
      coverage.set(r.application_a_id, covA - 1)
      coverage.set(r.application_b_id, covB - 1)
    }
  }

  // Chunks of 100 keep the id list under PostgREST's URL length limit.
  for (let i = 0; i < pruneIds.length; i += 100) {
    const { error } = await db
      .from('pairwise_comparisons')
      .delete()
      .in('id', pruneIds.slice(i, i + 100))
      .is('submitted_at', null)
    if (error) throw new Error(`prune delete failed: ${error.message}`)
  }

  return { success: true, pruned: pruneIds.length }
}

/**
 * Hand every open comparison of one reviewer to the lightest-loaded target who
 * doesn't already hold that pair (admin only). Submitted comparisons stay put.
 */
export async function reassignReviewer(env: Bindings, actor: Actor, input: PairwiseReassignReviewerPayload) {
  requireAdmin(actor)
  const db = serviceClient(env)
  const comparisons = await listCycleComparisons(db, input.cycle_id)

  const heldPairs = new Set<string>()
  const targetLoads = new Map<string, number>(input.target_reviewer_ids.map((id) => [id, 0]))
  for (const r of comparisons) {
    const [first, second] = sortedPair(r.application_a_id, r.application_b_id)
    heldPairs.add(`${r.reviewer_id}__${first}__${second}`)
    if (targetLoads.has(r.reviewer_id)) targetLoads.set(r.reviewer_id, (targetLoads.get(r.reviewer_id) ?? 0) + 1)
  }

  const openRows = comparisons.filter((r) => r.reviewer_id === input.from_reviewer_id && r.submitted_at === null)
  const idsByTarget = new Map<string, string[]>()

  for (const row of openRows) {
    const [first, second] = sortedPair(row.application_a_id, row.application_b_id)
    let recipient: string | undefined
    let minLoad = Infinity
    for (const t of input.target_reviewer_ids) {
      if (heldPairs.has(`${t}__${first}__${second}`)) continue
      const load = targetLoads.get(t) ?? 0
      if (load < minLoad) {
        minLoad = load
        recipient = t
      }
    }
    if (!recipient) continue
    heldPairs.add(`${recipient}__${first}__${second}`)
    targetLoads.set(recipient, (targetLoads.get(recipient) ?? 0) + 1)
    idsByTarget.set(recipient, [...(idsByTarget.get(recipient) ?? []), row.id])
  }

  let moved = 0
  for (const [targetId, ids] of idsByTarget) {
    for (let i = 0; i < ids.length; i += 100) {
      const { data, error } = await db
        .from('pairwise_comparisons')
        .update({ reviewer_id: targetId })
        .in('id', ids.slice(i, i + 100))
        .is('submitted_at', null)
        .select('id')
      // A failed chunk shows up as fewer `moved` than `totalOpen`, as before.
      if (!error) moved += data?.length ?? 0
    }
  }

  return { success: true, moved, totalOpen: openRows.length }
}

/** The only columns a submit may change. The pair and the reviewer are never written. */
const SUBMIT_COLUMNS = ['winner_application_id', 'reason_tags', 'notes', 'submitted_at'] as const

/**
 * Submit (or, during grading, change) the winner of one comparison.
 *
 * Replaces pairwise_write_own + protect_review_phase + the non-admin half of
 * protect_pairwise_immutable_fields, all of which the service key now passes:
 *   - staff only; a member submits only comparisons assigned to them. Someone
 *     else's comparison is a 404, as it was when RLS hid it from them;
 *   - members only while the cycle is grading (admins may correct any time);
 *   - only SUBMIT_COLUMNS are written, so the pair and reviewer can't change,
 *     and submitted_at is always set, so a submit can't un-submit.
 */
export async function submitComparison(
  env: Bindings,
  actor: Actor,
  comparisonId: string,
  input: PairwiseSubmitPayload,
) {
  requireStaff(actor)
  const db = serviceClient(env)

  const { data: comp, error: fetchError } = await db
    .from('pairwise_comparisons')
    .select('id, reviewer_id, application_a_id, application_b_id, cycle:cycles(current_phase)')
    .eq('id', comparisonId)
    .maybeSingle()
  if (fetchError) throw new Error(`comparison lookup failed: ${fetchError.message}`)

  const admin = isAdmin(actor)
  if (!comp || (!admin && comp.reviewer_id !== actor.id)) throw notFound('Comparison not found')
  if (!admin) {
    requirePhase(comp.cycle as unknown as { current_phase: RoundPhase }, ['grading'], 'pairwise comparisons')
  }

  if (![comp.application_a_id, comp.application_b_id].includes(input.winner_application_id)) {
    throw new HttpError(422, 'winner must be one of the compared applications')
  }

  const submittedAt = new Date().toISOString()
  const update: Record<(typeof SUBMIT_COLUMNS)[number], unknown> = {
    winner_application_id: input.winner_application_id,
    reason_tags: input.reason_tags || [],
    notes: input.notes || '',
    submitted_at: submittedAt,
  }

  let write = db.from('pairwise_comparisons').update(update).eq('id', comparisonId)
  // Belt and braces for members: the write itself is scoped to their own row,
  // so a comparison reassigned mid-submit matches nothing instead of moving.
  if (!admin) write = write.eq('reviewer_id', actor.id)
  const { data: written, error } = await write.select('id')

  if (error) throw new Error(`comparison submit failed: ${error.message}`)
  if (!written || written.length === 0) throw notFound('Comparison not found')

  return { id: comparisonId, winner_application_id: input.winner_application_id, submitted_at: submittedAt }
}
