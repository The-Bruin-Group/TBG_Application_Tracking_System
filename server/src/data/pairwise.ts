import { REVIEWER_COMPARISON_CAP } from '../types'
import type {
  Bindings,
  Stage,
  PairwiseAssignmentsPayload,
  PairwisePrunePayload,
  PairwiseReassignReviewerPayload,
  PairwiseRebalancePayload,
  PairwiseSubmitPayload,
} from '../types'
import type { Actor } from '../authz/actor'
import { HttpError, notFound } from '../authz/errors'
import { requireCurrentRound, requirePhase, type RoundPhase } from '../authz/phase'
import { isAdmin, requireAdmin, requireStaff } from '../authz/policies'
import { refuseOwnAmong } from './applications'
import { serviceClient } from './client'
import { chunks } from './shape'

const sortedPair = (a: string, b: string): [string, string] => (a < b ? [a, b] : [b, a])

const CAP_PAGE = 1000

/**
 * Refuses a batch that would take any reviewer past REVIEWER_COMPARISON_CAP in
 * a cycle (#164). Counts every comparison they already hold there, judged or
 * not, plus the batch's new pairs — a pair they already hold is skipped by the
 * insert, so it is not counted twice.
 */
async function enforceReviewerCap(
  env: Bindings,
  rows: { cycle_id: string; reviewer_id: string; application_a_id: string; application_b_id: string }[],
) {
  const db = serviceClient(env)
  const byCycle = new Map<string, Set<string>>()
  for (const r of rows) {
    const set = byCycle.get(r.cycle_id) ?? new Set<string>()
    set.add(r.reviewer_id)
    byCycle.set(r.cycle_id, set)
  }

  const held = new Set<string>()
  const load = new Map<string, number>()
  for (const [cycleId, reviewerIds] of byCycle) {
    for (let from = 0; ; from += CAP_PAGE) {
      const { data, error } = await db
        .from('pairwise_comparisons')
        .select('reviewer_id, application_a_id, application_b_id')
        .eq('cycle_id', cycleId)
        .in('reviewer_id', [...reviewerIds])
        .order('id')
        .range(from, from + CAP_PAGE - 1)
      if (error) throw new Error(`reviewer load read failed: ${error.message}`)
      for (const c of data ?? []) {
        const key = `${cycleId}:${c.reviewer_id}`
        held.add(`${key}:${c.application_a_id}:${c.application_b_id}`)
        load.set(key, (load.get(key) ?? 0) + 1)
      }
      if ((data ?? []).length < CAP_PAGE) break
    }
  }

  for (const r of rows) {
    const key = `${r.cycle_id}:${r.reviewer_id}`
    const pair = `${key}:${r.application_a_id}:${r.application_b_id}`
    if (held.has(pair)) continue
    held.add(pair)
    load.set(key, (load.get(key) ?? 0) + 1)
  }

  const over = [...load.values()].filter((n) => n > REVIEWER_COMPARISON_CAP).length
  if (over > 0) {
    throw new HttpError(
      409,
      `${over} reviewer${over === 1 ? '' : 's'} would pass ${REVIEWER_COMPARISON_CAP} comparisons this cycle. ` +
        'Reload the rankings page and generate again.',
    )
  }
}

/** The applications these reviewers sent in themselves, to who sent them. */
async function applicantsAmong(env: Bindings, reviewerIds: string[]): Promise<Map<string, string>> {
  const owner = new Map<string, string>()
  for (const ids of chunks([...new Set(reviewerIds)])) {
    const { data, error } = await serviceClient(env).from('applications').select('id, applicant_id').in('applicant_id', ids)
    if (error) throw new Error(`reviewer applications read failed: ${error.message}`)
    for (const a of data ?? []) owner.set(a.id as string, a.applicant_id as string)
  }
  return owner
}

/**
 * Insert planned comparisons (admin only). Each pair is stored with the smaller
 * id first (the table's check), and a pair a reviewer already holds is skipped.
 * Nothing is written if any reviewer would end up over the cap. A reviewer's own
 * application is left out of their comparisons.
 */
export async function createAssignments(env: Bindings, actor: Actor, input: PairwiseAssignmentsPayload) {
  requireAdmin(actor)
  if (input.assignments.length === 0) return { success: true, inserted: 0 }

  const planned = input.assignments.map((a) => {
    const [first, second] = sortedPair(a.application_a_id, a.application_b_id)
    return {
      cycle_id: a.cycle_id,
      reviewer_id: a.reviewer_id,
      pool: a.pool,
      application_a_id: first,
      application_b_id: second,
    }
  })

  // The browser plans without knowing whose application is whose.
  const ownedBy = await applicantsAmong(env, planned.map((r) => r.reviewer_id))
  const rows = planned.filter((r) => ownedBy.get(r.application_a_id) !== r.reviewer_id && ownedBy.get(r.application_b_id) !== r.reviewer_id)
  if (rows.length === 0) return { success: true, inserted: 0 }

  await enforceReviewerCap(env, rows)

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
 * is pruned only when BOTH candidates keep more than the target, and only while
 * unsubmitted — no judgment is ever deleted.
 *
 * One call: prune_pairwise_comparisons (migration 20260911170000) runs the same
 * greedy pass in the database. It used to page every comparison in the cycle
 * through the Worker, which passed the free plan's subrequest cap on large
 * cycles and, paging without an ORDER BY, could skip or repeat rows.
 */
export async function prune(env: Bindings, actor: Actor, input: PairwisePrunePayload) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).rpc('prune_pairwise_comparisons', {
    p_cycle: input.cycle_id,
    p_target: input.target_coverage,
  })
  if (error) throw new Error(`prune failed: ${error.message}`)
  return { success: true, pruned: Number(data ?? 0) }
}

/**
 * Hand every open comparison of one reviewer to the lightest-loaded target who
 * doesn't already hold that pair (admin only). Submitted comparisons stay put.
 * One call to reassign_pairwise_reviewer (migration 20260911170000).
 */
export async function reassignReviewer(env: Bindings, actor: Actor, input: PairwiseReassignReviewerPayload) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).rpc('reassign_pairwise_reviewer', {
    p_cycle: input.cycle_id,
    p_from: input.from_reviewer_id,
    p_targets: input.target_reviewer_ids,
  })
  if (error) throw new Error(`reassign failed: ${error.message}`)
  const result = (typeof data === 'string' ? JSON.parse(data) : data) as { moved?: number; total_open?: number } | null
  return { success: true, moved: result?.moved ?? 0, totalOpen: result?.total_open ?? 0 }
}

/** The only columns a submit may change. The pair and the reviewer are never written. */
const SUBMIT_COLUMNS = ['winner_application_id', 'reason_tags', 'notes', 'submitted_at'] as const

/**
 * Submit (or, during grading, change) the winner of one comparison.
 *
 * Replaces pairwise_write_own + protect_review_phase + the non-admin half of
 * protect_pairwise_immutable_fields (the triggers were dropped in stage 3d), so
 * these are the only checks:
 *   - staff only; a member submits only comparisons assigned to them. Someone
 *     else's comparison is a 404, as it was when RLS hid it from them;
 *   - members only while the resume round is grading (admins may correct any time);
 *   - nobody judges a comparison they are in;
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
    .select('id, reviewer_id, application_a_id, application_b_id, cycle:cycles(current_stage, current_phase)')
    .eq('id', comparisonId)
    .maybeSingle()
  if (fetchError) throw new Error(`comparison lookup failed: ${fetchError.message}`)

  const admin = isAdmin(actor)
  if (!comp || (!admin && comp.reviewer_id !== actor.id)) throw notFound('Comparison not found')
  if (!admin) {
    const cycle = comp.cycle as unknown as { current_stage: Stage; current_phase: RoundPhase }
    requireCurrentRound(cycle, 'application', 'Comparisons')
    requirePhase(cycle, ['grading'], 'pairwise comparisons')
  }
  await refuseOwnAmong(env, actor, [comp.application_a_id, comp.application_b_id])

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

/**
 * The admin pairwise tools' planning snapshot (admin only): the cycle's
 * comparisons, applications and staff as one JSON value built by
 * pairwise_admin_snapshot (migration 20260912120000).
 *
 * Returned as the database's own response body, unparsed. A large cycle's
 * snapshot is several megabytes, and parsing it here would spend far more than
 * the free plan's 10 ms of CPU for nothing — the browser parses it anyway. So
 * this is a raw PostgREST call rather than supabase-js, whose rpc() parses.
 */
export async function pairwiseSnapshotBody(env: Bindings, actor: Actor, cycleId: string): Promise<ReadableStream | null> {
  requireAdmin(actor)
  const url = (env.SUPABASE_URL || '').trim().replace(/\/+$/, '')
  const key = (env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
  const res = await fetch(`${url}/rest/v1/rpc/pairwise_admin_snapshot`, {
    method: 'POST',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ p_cycle: cycleId }),
  })
  if (!res.ok) {
    throw new Error(`pairwise snapshot failed: ${res.status} ${(await res.text()).slice(0, 300)}`)
  }
  return res.body
}
