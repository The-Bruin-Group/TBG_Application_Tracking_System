import type { Bindings, CycleCreatePayload, CycleUpdatePayload } from '../types'
import type { Actor } from '../authz/actor'
import { HttpError, conflict, notFound } from '../authz/errors'
import { requireAdmin } from '../authz/policies'
import { serviceClient } from './client'

/**
 * Recruitment cycles: the list every screen starts from, and the admin's
 * controls over them.
 *
 * The columns are spelled out, never `*`. The browser used to read cycles
 * through a column-level grant that leaves out webhook_secret — the one secret
 * on the row, which is what authenticates the Google Form. The service key
 * ignores column grants, so this list is now the thing keeping it private
 * (the webhook settings screen has its own admin-only route for it).
 */
export const CYCLE_COLUMNS =
  'id, name, season, year, is_active, current_stage, current_phase, applications_open_at, applications_close_at, round_started_at, round_ends_at, decisions_release_at, target_class_size, field_config'

/**
 * Every cycle, newest first. Anyone signed in — applicants need the name and
 * dates of the cycle they applied to, and the list is not sensitive (the old
 * cycles_read policy: auth.uid() is not null).
 */
export async function listCycles(env: Bindings, _actor: Actor) {
  const { data, error } = await serviceClient(env)
    .from('cycles')
    .select(CYCLE_COLUMNS)
    .order('year', { ascending: false })
    .order('season', { ascending: false })
  if (error) throw new Error(`cycles read failed: ${error.message}`)
  return data ?? []
}

/**
 * The cycle functions refuse with their own messages, written for the admin:
 * 22000 for a bad value ("Applications must close after they open."), 23505 for
 * a duplicate season, 42501 for the one state rule left once the admin check
 * has passed ("Close the cycle before deleting it."). Those reach the admin;
 * anything else is a generic 500.
 */
function refusal(what: string, error: { code?: string; message: string }): Error {
  if (error.code === '22000' || error.code === 'P0001') return new HttpError(422, error.message)
  if (error.code === '23505' || error.code === '42501') return conflict(error.message)
  return new Error(`${what} failed: ${error.message}`)
}

export async function createCycle(env: Bindings, actor: Actor, input: CycleCreatePayload) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).rpc('create_cycle', {
    p_name: input.name,
    p_season: input.season,
    p_year: input.year,
    p_applications_open_at: input.applications_open_at,
    p_applications_close_at: input.applications_close_at,
    p_decisions_release_at: input.decisions_release_at ?? null,
    p_target_class_size: input.target_class_size,
    p_activate: input.activate,
    p_copy_questions_from: input.copy_questions_from ?? null,
  })
  if (error) throw refusal('create cycle', error)
  return data as { id: string }
}

export async function activateCycle(env: Bindings, actor: Actor, cycleId: string) {
  requireAdmin(actor)
  const { error } = await serviceClient(env).rpc('activate_cycle', { p_cycle: cycleId })
  if (error) throw error.code === '22000' ? notFound(error.message) : refusal('activate cycle', error)
}

export async function closeCycle(env: Bindings, actor: Actor, cycleId: string) {
  requireAdmin(actor)
  const { error } = await serviceClient(env).rpc('close_cycle', { p_cycle: cycleId })
  if (error) throw error.code === '22000' ? notFound(error.message) : refusal('close cycle', error)
}

/** Storage removes by name in batches; 1,000 is the API's page size. */
const REMOVE_CHUNK = 1000

/**
 * Permanently delete a closed cycle and everything scoped to it (admin only).
 *
 * delete_cycle removes the rows and returns the cohort's document paths; the
 * files themselves must go through the Storage API, because Supabase refuses
 * SQL deletes on storage.objects. That used to happen in the browser after the
 * RPC returned — so closing the tab in between orphaned every file. Now both
 * halves run here. A failed file removal does not undo the delete; it is
 * reported so the admin knows files were left behind.
 */
export async function deleteCycle(
  env: Bindings,
  actor: Actor,
  cycleId: string,
): Promise<{ unremoved_files: number }> {
  requireAdmin(actor)
  const db = serviceClient(env)
  const { data, error } = await db.rpc('delete_cycle', { p_cycle: cycleId })
  if (error) throw error.code === '22000' ? notFound(error.message) : refusal('delete cycle', error)

  const paths = ((data as { storage_paths?: string[] } | null)?.storage_paths ?? []).filter(Boolean)
  let unremoved = 0
  for (let i = 0; i < paths.length; i += REMOVE_CHUNK) {
    const chunk = paths.slice(i, i + REMOVE_CHUNK)
    const { error: rmError } = await db.storage.from('documents').remove(chunk)
    if (rmError) {
      console.error('delete cycle: could not remove document files', cycleId, rmError.message)
      unremoved += chunk.length
    }
  }
  return { unremoved_files: unremoved }
}

/**
 * Move the cycle's round or phase (admin only). Only these two columns are
 * writable here — the old cycles_admin_write policy let an admin's browser
 * update any column, including webhook_secret and is_active, which have their
 * own routes. A stage change resets the phase to 'setup' in the database
 * (reset_phase_on_stage_change).
 */
export async function updateCycleRound(
  env: Bindings,
  actor: Actor,
  cycleId: string,
  input: CycleUpdatePayload,
) {
  requireAdmin(actor)
  const fields: Record<string, string> = {}
  if (input.current_stage !== undefined) fields.current_stage = input.current_stage
  if (input.current_phase !== undefined) fields.current_phase = input.current_phase

  const { data, error } = await serviceClient(env)
    .from('cycles')
    .update(fields)
    .eq('id', cycleId)
    .select('id')
  if (error) throw refusal('update cycle', error)
  if (!data || data.length === 0) throw notFound('cycle not found')
}

/**
 * A cycle's Google Form webhook secret (admin only), or the live cycle's when
 * `cycleId` is omitted. The one read that may return webhook_secret.
 */
export async function webhookConfig(env: Bindings, actor: Actor, cycleId?: string) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).rpc('get_cycle_webhook_secret', { p_cycle: cycleId ?? null })
  if (error) throw error.code === '22000' ? notFound(error.message) : refusal('webhook secret', error)
  return data
}

/** Replace a cycle's webhook secret (admin only); the Apps Script must be updated to match. */
export async function rotateWebhookSecret(env: Bindings, actor: Actor, cycleId: string) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).rpc('rotate_cycle_webhook_secret', { p_cycle: cycleId })
  if (error) throw error.code === '22000' ? notFound(error.message) : refusal('rotate webhook secret', error)
  return data
}
