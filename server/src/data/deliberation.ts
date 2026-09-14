import type {
  Bindings,
  DeliberationAdvancePayload,
  DeliberationResetPayload,
  DeliberationStatusPayload,
} from '../types'
import type { Actor } from '../authz/actor'
import { HttpError } from '../authz/errors'
import { requireAdmin } from '../authz/policies'
import { serviceClient } from './client'

/**
 * The transition functions refuse bad input with their own P0001 messages,
 * which still reach the admin as a 422; anything else is unexpected and becomes
 * a generic 500 rather than echoing Postgres.
 */
function refusal(what: string, error: { code?: string; message: string }): Error {
  if (error.code === 'P0001') return new HttpError(422, error.message)
  return new Error(`${what} failed: ${error.message}`)
}

/**
 * Advance candidates to a stage (admin only). The actor is recorded against
 * every application in application_events (migration 20260911180000).
 */
export async function advanceCandidates(env: Bindings, actor: Actor, input: DeliberationAdvancePayload) {
  requireAdmin(actor)
  const { error } = await serviceClient(env).rpc('batch_advance_candidates_for_actor', {
    p_app_ids: input.app_ids,
    p_target_stage: input.target_stage,
    p_actor: actor.id,
  })
  if (error) throw refusal('advance', error)
}

/** Set candidates' status — a decision (admin only). The actor is recorded. */
export async function setCandidateStatus(env: Bindings, actor: Actor, input: DeliberationStatusPayload) {
  requireAdmin(actor)
  const { error } = await serviceClient(env).rpc('batch_set_candidate_status_for_actor', {
    p_app_ids: input.app_ids,
    p_status: input.status,
    p_note: input.note,
    p_actor: actor.id,
  })
  if (error) throw refusal('status change', error)
}

/** Put one candidate back to in_progress at a stage (admin only). The actor is recorded. */
export async function resetCandidate(env: Bindings, actor: Actor, input: DeliberationResetPayload) {
  requireAdmin(actor)
  const { error } = await serviceClient(env).rpc('reset_candidate_stage_status_for_actor', {
    p_app_id: input.app_id,
    p_stage: input.stage,
    p_actor: actor.id,
  })
  if (error) throw refusal('reset', error)
}

export interface NotifyTarget {
  id: string
  cycle_id: string
  email: string | null
  first_name: string | null
  last_name: string | null
  full_name: string | null
  status: string
  stage: string
  decision_notified_at: string | null
}

/** The applications a decision email batch is about (admin only). */
export async function loadNotifyTargets(env: Bindings, actor: Actor, appIds: string[]): Promise<NotifyTarget[]> {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env)
    .from('applications')
    .select('id, cycle_id, email, first_name, last_name, full_name, status, stage, decision_notified_at')
    .in('id', appIds)
  if (error || !data) throw new HttpError(422, 'Failed to load applications for notification.')
  return data as NotifyTarget[]
}

/** A cycle's display name for email copy, with the old fallback. Admin only. */
export async function cycleName(env: Bindings, actor: Actor, cycleId: string): Promise<string> {
  requireAdmin(actor)
  const { data } = await serviceClient(env).from('cycles').select('name').eq('id', cycleId).maybeSingle()
  return (data as { name?: string } | null)?.name || 'TBG Recruitment'
}

/**
 * Record that decision emails went out: stamp decision_notified_at and write
 * one application_events row per application, attributed to the admin who
 * sent them. Best-effort, as before — the emails are already sent, so a failed
 * write is logged rather than failing the request.
 */
export async function recordNotified(
  env: Bindings,
  actor: Actor,
  sent: { appId: string; note: string }[],
): Promise<void> {
  requireAdmin(actor)
  if (sent.length === 0) return
  const db = serviceClient(env)

  const { error: updateErr } = await db
    .from('applications')
    .update({ decision_notified_at: new Date().toISOString() })
    .in('id', sent.map((s) => s.appId))
  if (updateErr) console.error('Failed to update decision_notified_at:', updateErr.message)

  const { error: eventErr } = await db.from('application_events').insert(
    sent.map((s) => ({ application_id: s.appId, actor_id: actor.id, note: s.note })),
  )
  if (eventErr) console.error('Failed to insert audit events:', eventErr.message)
}
