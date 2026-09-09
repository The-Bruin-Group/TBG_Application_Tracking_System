import { Hono } from 'hono'
import type { AppContext } from '../types'
import { TeamInviteSchema, TeamSetRoleSchema } from '../types'
import { authMiddleware, requireAdminMiddleware } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'
import { readBody } from '../lib/http'
import { interpolate, sendEmail } from '../lib/email'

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

  const [payload, err] = await readBody(c, TeamInviteSchema)
  if (err) return err

  const { error: upsertError } = await supabase
    .from('staff_allowlist')
    .upsert(
      {
        email: payload.email.toLowerCase(),
        role: payload.role,
        full_name: payload.full_name,
        first_name: payload.first_name,
        last_name: payload.last_name,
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

  // Send the invite email using unified sendEmail
  if (c.env.RESEND_API_KEY) {
    // Fetch global team_invite template
    const { data: template } = await supabase
      .from('email_templates')
      .select('subject, html_body')
      .is('cycle_id', null)
      .eq('template_type', 'team_invite')
      .maybeSingle()

    const origin = c.req.header('origin') || c.req.header('referer') || ''
    let baseOrigin = ''
    try {
      if (origin) baseOrigin = new URL(origin).origin
    } catch {
      // invalid origin header, fallback below
    }
    const signupUrl = baseOrigin ? `${baseOrigin}/login?mode=signup` : '/login?mode=signup'

    // Both halves arrive parsed (see TeamInviteSchema) — nothing is guessed here.
    // With no name on the invite the greeting has to stay generic, since
    // "Welcome ," reads worse than "Welcome there".
    const firstName = payload.first_name
    const lastName = payload.last_name
    const fullName = payload.full_name || ''
    const greeting = firstName || fullName || 'there'

    const context: Record<string, string> = {
      name: greeting,
      full_name: fullName || greeting,
      first_name: greeting,
      last_name: lastName,
      signup_url: signupUrl,
    }

    const defaultHtml = `<p>Welcome {{name}} to The Bruin Group Recruitment Platform.</p><p>We are happy to have you on board. Click on the link below and create your account and you will have access to the system!</p><p><a href="${signupUrl}">Create your account</a></p>`
    let rawHtml = template?.html_body || defaultHtml
    // In case the template stored the old broken domain, rewrite it
    rawHtml = rawHtml.replace(/https:\/\/thebruingroup-recruitment\.com\/signup/g, signupUrl)

    const subject = interpolate(template?.subject || 'Invitation to join The Bruin Group ATS', context, { escapeHtml: false })
    const html = interpolate(rawHtml, context, { escapeHtml: true })

    const result = await sendEmail(c.env.RESEND_API_KEY, {
      to: payload.email.toLowerCase(),
      subject,
      html,
    })

    if (!result.success) {
      console.error('Failed to send invite email to', payload.email, '-', result.error)
      return c.json(
        {
          warning: `Invite saved, but the notification email could not be sent: ${result.error}`,
        },
        200
      )
    }
  } else {
    console.error('RESEND_API_KEY is not set — invite email was not sent')
    return c.json(
      {
        warning:
          'Invite saved, but no notification email was sent because email is not configured.',
      },
      200
    )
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

  const [payload, err] = await readBody(c, TeamSetRoleSchema)
  if (err) return err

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
