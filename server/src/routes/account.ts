import { Hono } from 'hono'
import type { AppContext } from '../types'
import { authMiddleware } from '../middleware/auth'
import { getSupabaseClient, getSupabaseServiceClient } from '../lib/supabase'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)

/**
 * DELETE /api/account: permanently delete the authenticated applicant's account.
 *
 * Two actors are needed. The DB rows are deleted by delete_my_account() called
 * as the applicant — the function enforces "applicants only" via auth.uid(), so
 * it must see the caller's JWT. The document blobs are then removed with the
 * service role: SQL can't delete storage rows (Supabase blocks it), and a
 * submitted applicant lacks RLS permission to remove their own resume through
 * the Storage API. Rows go first (the irreversible identity deletion the user
 * asked for), then the returned paths are purged best-effort — a failed purge
 * leaves orphaned bytes for a later sweep but must not fail the deletion.
 */
router.delete('/', async (c) => {
  const token = c.get('token')
  const userClient = getSupabaseClient(c.env, token)

  const { data, error } = await userClient.rpc('delete_my_account')
  if (error) {
    return c.json({ detail: error.message }, 422)
  }
  if (data && (data as { ok?: boolean }).ok === false) {
    return c.json({ detail: (data as { error?: string }).error || 'Failed to delete account' }, 422)
  }

  const paths = ((data as { storage_paths?: string[] } | null)?.storage_paths ?? []).filter(
    (p): p is string => !!p && p.trim() !== '',
  )

  if (paths.length > 0) {
    try {
      const admin = getSupabaseServiceClient(c.env)
      const { error: rmError } = await admin.storage.from('documents').remove(paths)
      if (rmError) {
        // Account is already deleted; log the leak for a later sweep rather than
        // failing a deletion the user cannot retry.
        console.warn('account delete: storage purge failed —', rmError.message, paths)
      }
    } catch (err) {
      console.warn(
        'account delete: service client unavailable —',
        err instanceof Error ? err.message : 'unknown',
      )
    }
  }

  return c.body(null, 204)
})

export default router
