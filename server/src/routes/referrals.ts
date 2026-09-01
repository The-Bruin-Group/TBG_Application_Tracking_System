import { Hono } from 'hono'
import type { AppContext } from '../types'
import { ReferralSaveSchema } from '../types'
import {
  authMiddleware,
  getDbUserRole,
  requireStaffMiddleware,
} from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'
import { readBody } from '../lib/http'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)

/**
 * PUT /api/referrals: Save referral with author_id = auth.uid() (staff only).
 */
router.put('/', requireStaffMiddleware, async (c) => {
  const user = c.get('user')
  const supabase = getSupabaseClient(c.env, c.get('token'))

  const [payload, err] = await readBody(c, ReferralSaveSchema)
  if (err) return err

  const { data: row, error: upsertError } = await supabase
    .from('referrals')
    .upsert(
      {
        cycle_id: payload.cycle_id,
        application_id: payload.application_id,
        author_id: user.id,
        body: payload.body,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'application_id,author_id' }
    )
    .select('id, cycle_id, application_id, author_id, body, created_at, updated_at')
    .single()

  if (upsertError) {
    if (upsertError.code === '42501' || upsertError.message?.includes('permission')) {
      return c.json({ detail: 'Only the author may save their referral' }, 403)
    }
    return c.json({ detail: upsertError.message }, 422)
  }

  return c.json({
    id: row.id,
    cycle_id: row.cycle_id,
    application_id: row.application_id,
    author_id: row.author_id,
    body: row.body,
    created_at: row.created_at,
    updated_at: row.updated_at,
  })
})

/**
 * DELETE /api/referrals/:id: Delete referral.
 *
 * Staff only; the role decides whether the delete is scoped to the caller's own
 * referral (member) or any (admin), so it stays inline rather than using the
 * staff middleware.
 */
router.delete('/:id', async (c) => {
  const referralId = c.req.param('id')
  const user = c.get('user')
  const supabase = getSupabaseClient(c.env, c.get('token'))

  const role = await getDbUserRole(c)
  if (role !== 'admin' && role !== 'member') {
    return c.json({ detail: 'staff only' }, 403)
  }

  let query = supabase.from('referrals').delete().eq('id', referralId)

  // Defense-in-depth: only admins can delete other people's referrals
  if (role !== 'admin') {
    query = query.eq('author_id', user.id)
  }

  const { error: deleteError } = await query

  if (deleteError) {
    return c.json({ detail: deleteError.message }, 422)
  }

  return c.body(null, 204)
})

export default router
