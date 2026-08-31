import { Hono } from 'hono'
import type { AppContext } from '../types'
import { TeamInviteSchema, TeamSetRoleSchema } from '../types'
import { authMiddleware, requireAdminMiddleware } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)
router.use('*', requireAdminMiddleware)

/**
 * POST /api/team/invite: Invite staff to allowlist (admin only).
 */
router.post('/invite', async (c) => {
  const user = c.get('user')
  const token = c.get('token')
  const supabase = getSupabaseClient(c.env, token)

  let rawBody: unknown
  try {
    rawBody = await c.req.json()
  } catch {
    return c.json({ detail: 'Invalid JSON body' }, 422)
  }

  const parseResult = TeamInviteSchema.safeParse(rawBody)
  if (!parseResult.success) {
    return c.json({ detail: parseResult.error.issues }, 422)
  }

  const payload = parseResult.data

  const { error: upsertError } = await supabase
    .from('staff_allowlist')
    .upsert(
      {
        email: payload.email.toLowerCase(),
        role: payload.role,
        full_name: payload.full_name,
        invited_by: user.id,
        invited_at: new Date().toISOString(),
      },
      { onConflict: 'email' }
    )

  if (upsertError) {
    if (upsertError.message?.includes('approved club email domain') || upsertError.code === 'P0001') {
      return c.json(
        { detail: 'That address is not on an approved club email domain.' },
        422
      )
    }
    return c.json({ detail: upsertError.message }, 422)
  }

  return c.body(null, 204)
})

/**
 * DELETE /api/team/invite/:email: Revoke invite (admin only).
 */
router.delete('/invite/:email', async (c) => {
  const email = c.req.param('email')
  const token = c.get('token')
  const supabase = getSupabaseClient(c.env, token)

  const { error: deleteError } = await supabase
    .from('staff_allowlist')
    .delete()
    .eq('email', decodeURIComponent(email).toLowerCase())

  if (deleteError) {
    return c.json({ detail: deleteError.message }, 422)
  }

  return c.body(null, 204)
})

/**
 * PATCH /api/team/roles/:userId: Set role (admin only).
 */
router.patch('/roles/:userId', async (c) => {
  const userId = c.req.param('userId')
  const token = c.get('token')
  const supabase = getSupabaseClient(c.env, token)

  let rawBody: unknown
  try {
    rawBody = await c.req.json()
  } catch {
    return c.json({ detail: 'Invalid JSON body' }, 422)
  }

  const parseResult = TeamSetRoleSchema.safeParse(rawBody)
  if (!parseResult.success) {
    return c.json({ detail: parseResult.error.issues }, 422)
  }

  const payload = parseResult.data

  const { error: updateError } = await supabase
    .from('users')
    .update({ role: payload.role })
    .eq('id', userId)

  if (updateError) {
    if (updateError.message?.includes('approved club email domain') || updateError.code === 'P0001') {
      return c.json(
        { detail: 'That address is not on an approved club email domain.' },
        422
      )
    }
    return c.json({ detail: updateError.message }, 422)
  }

  return c.body(null, 204)
})

export default router
