import type { Bindings, CycleCreatePayload, CycleUpdatePayload } from '../types'
import type { Actor } from '../authz/actor'
import { conflict, notFound, stale } from '../authz/errors'
import { requireAdmin } from '../authz/policies'
import { cohortStage } from '../lib/stages'
import { serviceClient } from './client'
import { refusal } from './refusal'
import { withThumbs } from './thumbnails'
import { chunks } from './shape'

/**
 * Recruitment cycles: the list every screen starts from, and the admin's
 * controls over them.
 *
 * The columns are spelled out, never `*`. Every signed-in user, applicants
 * included, gets this list, and the service key ignores column grants, so a
 * column added to the table stays private until it is named here.
 */
export const CYCLE_COLUMNS =
  'id, name, season, year, is_active, current_stage, current_phase, applications_open_at, applications_close_at, round_started_at, round_ends_at, decisions_release_at, field_config, form_layout'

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
 * Two more refusals the cycle functions word for the admin: 23505 for a
 * duplicate season, and 42501 for the one state rule left once the admin check
 * has passed ("Close the cycle before deleting it.").
 */
function cycleRefusal(what: string, error: { code?: string; message: string }): Error {
  if (error.code === '23505' || error.code === '42501') return conflict(error.message)
  return refusal(what, error)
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
    p_activate: input.activate,
    p_copy_questions_from: input.copy_questions_from ?? null,
  })
  if (error) throw cycleRefusal('create cycle', error)
  return data as { id: string }
}

export async function activateCycle(env: Bindings, actor: Actor, cycleId: string) {
  requireAdmin(actor)
  const { error } = await serviceClient(env).rpc('activate_cycle', { p_cycle: cycleId })
  if (error) throw error.code === '22000' ? notFound(error.message) : cycleRefusal('activate cycle', error)
}

export async function closeCycle(env: Bindings, actor: Actor, cycleId: string) {
  requireAdmin(actor)
  const { error } = await serviceClient(env).rpc('close_cycle', { p_cycle: cycleId })
  if (error) throw error.code === '22000' ? notFound(error.message) : cycleRefusal('close cycle', error)
}

/** Storage removes by name, up to 1,000 at a time; half that leaves room for thumbnails. */
const REMOVE_CHUNK = 500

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
  if (error) throw error.code === '22000' ? notFound(error.message) : cycleRefusal('delete cycle', error)

  const paths = ((data as { storage_paths?: string[] } | null)?.storage_paths ?? []).filter(Boolean)
  let unremoved = 0
  for (const chunk of chunks(paths, REMOVE_CHUNK)) {
    const { error: rmError } = await db.storage.from('documents').remove(withThumbs(chunk))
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
 * update any column, including is_active, which has its own routes. A stage
 * change resets the phase to 'setup' in the database
 * (reset_phase_on_stage_change). A tab from before Showcase and Final Round
 * became one round may still ask for final_round, which means that round.
 */
export async function updateCycleRound(
  env: Bindings,
  actor: Actor,
  cycleId: string,
  input: CycleUpdatePayload,
) {
  requireAdmin(actor)
  const fields: Record<string, string> = {}
  if (input.current_stage !== undefined) fields.current_stage = cohortStage(input.current_stage)
  if (input.current_phase !== undefined) fields.current_phase = input.current_phase

  const db = serviceClient(env)
  let update = db.from('cycles').update(fields).eq('id', cycleId)
  // In the write itself, so nobody can move the cycle between a check and it.
  if (input.seen) {
    update = update.eq('current_stage', input.seen.current_stage).eq('current_phase', input.seen.current_phase)
  }
  const { data, error } = await update.select('id')
  if (error) throw cycleRefusal('update cycle', error)
  if (data && data.length > 0) return

  if (input.seen) {
    const { data: cycle, error: readError } = await db.from('cycles').select('id').eq('id', cycleId).maybeSingle()
    if (readError) throw new Error(`cycle read failed: ${readError.message}`)
    if (cycle) throw stale('Someone else has moved this cycle since you opened the page. Check the round and phase, then try again.')
  }
  throw notFound('cycle not found')
}
