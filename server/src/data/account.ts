import type { Bindings } from '../types'
import type { Actor } from '../authz/actor'
import { forgetActor } from '../authz/actor'
import { forbidden, notFound } from '../authz/errors'
import { requireSignedIn } from '../authz/policies'
import { serviceClient } from './client'
import { ownUploadPaths } from './draftFiles'
import { withThumbs } from './thumbnails'

/**
 * Permanently delete the actor's own account. Applicants only: staff accounts
 * are removed by an admin from the Team screen, never self-deleted here.
 *
 * Rows go first — the irreversible identity deletion the user asked for —
 * through delete_applicant_account, which is service-role only and also refuses
 * a non-applicant target. The returned document paths, and anything they
 * uploaded without submitting, are then purged from Storage best-effort: SQL
 * cannot delete storage objects, and a failed purge leaves orphaned bytes for a
 * later sweep rather than failing a deletion the user cannot retry.
 *
 * Deactivated applicants may still delete their account, as before.
 */
export async function deleteOwnAccount(env: Bindings, actor: Actor): Promise<void> {
  requireSignedIn(actor)
  if (actor.role !== 'applicant') {
    throw forbidden('staff accounts cannot be self-deleted via applicant portal')
  }

  const db = serviceClient(env)
  const { data, error } = await db.rpc('delete_applicant_account', { p_applicant: actor.id })

  if (error) {
    if (error.code === 'P0002') throw notFound('account not found')
    // 42501 from the function means its own guards fired — the actor check
    // above should make that impossible, so treat it as a refusal, not a crash.
    if (error.code === '42501') throw forbidden('staff accounts cannot be self-deleted via applicant portal')
    throw new Error(`account deletion failed: ${error.message}`)
  }

  forgetActor(actor.id)

  const recorded = ((data as { storage_paths?: string[] } | null)?.storage_paths ?? []).filter(
    (p): p is string => typeof p === 'string' && p.trim() !== '',
  )
  const paths = [...new Set([...withThumbs(recorded), ...ownUploadPaths(actor.id)])]

  try {
    const { error: rmError } = await db.storage.from('documents').remove(paths)
    if (rmError) console.warn('account delete: storage purge failed —', rmError.message, paths)
  } catch (err) {
    console.warn('account delete: storage purge threw —', err instanceof Error ? err.message : 'unknown', paths)
  }
}
