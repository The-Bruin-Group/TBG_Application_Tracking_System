import { Hono } from 'hono'
import type { AppContext } from '../types'
import { ReferralSaveSchema } from '../types'
import { authMiddleware, getDbUserRole } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)

/**
 * PUT /api/referrals: Save referral with author_id = auth.uid().
 */
router.put('/', async (c) => {
  const user = c.get('user')
  const token = c.get('token')
  const supabase = getSupabaseClient(c.env, token)

  const role = await getDbUserRole(c)
  if (role !== 'admin' && role !== 'member') {
    return c.json({ detail: 'Only staff may submit referrals' }, 403)
  }

  let rawBody: unknown
  try {
    rawBody = await c.req.json()
  } catch {
    return c.json({ detail: 'Invalid JSON body' }, 422)
  }

  const parseResult = ReferralSaveSchema.safeParse(rawBody)
  if (!parseResult.success) {
    return c.json({ detail: parseResult.error.issues }, 422)
  }

  const payload = parseResult.data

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
      { onConflict: 'cycle_id,author_id' }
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
 */
router.delete('/:id', async (c) => {
  const referralId = c.req.param('id')
  const user = c.get('user')
  const token = c.get('token')
  const supabase = getSupabaseClient(c.env, token)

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
