import type { Bindings, Stage } from '../types'
import type { Actor } from '../authz/actor'
import type { RoundPhase } from '../authz/phase'
import { notFound } from '../authz/errors'
import { requireAdmin } from '../authz/policies'
import { serviceClient } from './client'

/**
 * An application plus the cycle facts every policy needs about it.
 *
 * Most authorization questions are "this actor, this application, in this
 * application's cycle": who owns it, which round names are blind in, which
 * phase edits are open in, whether the deadline has passed. Loading both in one
 * embedded select means each data function asks the database once and then
 * runs as many policy checks as it likes against the result.
 */
export interface ApplicationContext {
  id: string
  applicant_id: string | null
  cycle_id: string
  cycle: {
    current_stage: Stage
    current_phase: RoundPhase
    applications_close_at: string | null
  }
}

export async function findApplicationContext(
  env: Bindings,
  applicationId: string,
): Promise<ApplicationContext> {
  const { data, error } = await serviceClient(env)
    .from('applications')
    .select('id, applicant_id, cycle_id, cycle:cycles(current_stage, current_phase, applications_close_at)')
    .eq('id', applicationId)
    .maybeSingle()

  if (error) throw new Error(`application lookup failed: ${error.message}`)
  if (!data) throw notFound('application not found')
  return data as unknown as ApplicationContext
}

// ---------------------------------------------------------------------------
// Admin: move one applicant to the next round
// ---------------------------------------------------------------------------

const COHORT: Stage[] = ['application', 'coffee_chat', 'group_showcase', 'decision']

/**
 * Advance one application to the next cohort round and reset it to in_progress
 * (admin only). A candidate already in the last round is left where they are.
 * The move and its application_events row are written by one RPC, so they
 * commit or fail together; the event names the admin, which under the service
 * key only this code knows.
 */
export async function advanceApplication(env: Bindings, actor: Actor, appId: string) {
  requireAdmin(actor)
  const db = serviceClient(env)

  const { data: current, error: fetchError } = await db
    .from('applications')
    .select('stage, status')
    .eq('id', appId)
    .maybeSingle()
  if (fetchError) throw new Error(`application lookup failed: ${fetchError.message}`)
  if (!current) throw notFound('Application not found')

  const index = COHORT.indexOf(current.stage)
  if (index === -1 || index >= COHORT.length - 1) {
    return { stage: current.stage as Stage, status: current.status as string }
  }
  const nextStage = COHORT[index + 1]

  const { data: moved, error: advanceError } = await db.rpc('batch_advance_candidates_for_actor', {
    p_app_ids: [appId],
    p_target_stage: nextStage,
    p_actor: actor.id,
  })
  if (advanceError) throw new Error(`advance failed: ${advanceError.message}`)
  // Deleted between the lookup and the move.
  if (moved === 0) throw notFound('Application not found')

  return { stage: nextStage, status: 'in_progress' }
}
