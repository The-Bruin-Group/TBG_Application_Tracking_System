import type { ApplicantPool, Bindings, Stage } from '../types'
import type { Actor } from '../authz/actor'
import { isAdmin, requireStaff } from '../authz/policies'
import { withoutOwn } from './applications'
import { serviceClient } from './client'

/**
 * Scoring reads. Nothing here computes a score: every number comes from
 * Postgres (application_scores, application_rankings(), pairwise_reviewer_progress(),
 * …) so the UI and an export can never disagree. These only decide who may
 * ask — staff, as each function's own is_staff() guard and the views'
 * `where is_staff()` did — and pass the rows through untouched (numerics stay
 * strings; the client parses them as it always has).
 */

async function staffRpc(env: Bindings, actor: Actor, fn: string, args: Record<string, unknown>) {
  requireStaff(actor)
  const { data, error } = await serviceClient(env).rpc(fn, args)
  if (error) throw new Error(`${fn} failed: ${error.message}`)
  return data ?? []
}

/** staffRpc for rows about candidates: a member never gets their own. */
const candidateRpc = async (env: Bindings, actor: Actor, fn: string, args: Record<string, unknown>) =>
  withoutOwn(env, actor, (await staffRpc(env, actor, fn, args)) as unknown[])

/**
 * Interview-round averages and notes come from other graders, so members get
 * none of them, in any phase. Empty rather than a 403, which an already open tab
 * would show as a failed load.
 */
const graderRpc = async (env: Bindings, actor: Actor, fn: string, args: Record<string, unknown>): Promise<unknown[]> => {
  requireStaff(actor)
  return isAdmin(actor) ? ((await staffRpc(env, actor, fn, args)) as unknown[]) : []
}

export async function applicationScores(env: Bindings, actor: Actor, cycleId: string, stage?: Stage) {
  requireStaff(actor)
  if (!isAdmin(actor)) return []
  let query = serviceClient(env)
    .from('application_scores')
    .select('application_id, cycle_id, stage, complete_reviews, total_reviews, mean_score, low_score, high_score')
    .eq('cycle_id', cycleId)
  if (stage) query = query.eq('stage', stage)
  const { data, error } = await query
  if (error) throw new Error(`application scores read failed: ${error.message}`)
  return data ?? []
}

export const applicationRankings = (env: Bindings, actor: Actor, cycleId: string, pool?: ApplicantPool) =>
  candidateRpc(env, actor, 'application_rankings', { p_cycle: cycleId, p_pool: pool ?? null })

export const pairwiseReviewerProgress = (env: Bindings, actor: Actor, cycleId: string, pool?: ApplicantPool) =>
  staffRpc(env, actor, 'pairwise_reviewer_progress', { p_cycle: cycleId, p_pool: pool ?? null })

export const adjustedScores = (env: Bindings, actor: Actor, cycleId: string, stage: Stage) =>
  graderRpc(env, actor, 'application_scores_adjusted', { p_cycle: cycleId, p_stage: stage })

export const roundReviewNotes = (env: Bindings, actor: Actor, cycleId: string, stage: Stage) =>
  graderRpc(env, actor, 'round_review_notes', { p_cycle: cycleId, p_stage: stage })

/**
 * What a round scores and what each 1-5 means. Staff only: applicants have no
 * use for how they are graded.
 */
export async function roundCategories(env: Bindings, actor: Actor, cycleId: string, stage?: Stage) {
  requireStaff(actor)
  let query = serviceClient(env)
    .from('round_categories')
    .select('stage, key, label, position')
    .eq('cycle_id', cycleId)
    .order('position')
  if (stage) query = query.eq('stage', stage)
  const { data, error } = await query
  if (error) throw new Error(`round categories read failed: ${error.message}`)
  return data ?? []
}

export async function rubricBands(env: Bindings, actor: Actor, cycleId: string, stage?: Stage) {
  requireStaff(actor)
  let query = serviceClient(env)
    .from('rubric_bands')
    .select('stage, category_key, score, title, detail')
    .eq('cycle_id', cycleId)
    .order('score', { ascending: false })
  if (stage) query = query.eq('stage', stage)
  const { data, error } = await query
  if (error) throw new Error(`rubric bands read failed: ${error.message}`)
  return data ?? []
}
