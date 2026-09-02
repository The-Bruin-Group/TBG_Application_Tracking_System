import { Hono } from 'hono'
import { Resend } from 'resend'
import type { AppContext } from '../types'
import { TeamInviteSchema, TeamSetRoleSchema } from '../types'
import { authMiddleware, requireAdminMiddleware } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'
import { readBody } from '../lib/http'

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

  // Send the invite email using Resend
  if (c.env.RESEND_API_KEY) {
    const resend = new Resend(c.env.RESEND_API_KEY)
    
    // Fetch global team_invite template
    const { data: template } = await supabase
      .from('email_templates')
      .select('subject, html_body')
      .is('cycle_id', null)
      .eq('template_type', 'team_invite')
      .maybeSingle()

    // Fallback if template is not configured
    const subject = template?.subject || 'Invitation to join The Bruin Group ATS'
    let html = template?.html_body || `<p>Welcome {{name}} to The Bruin Group Recruitment Platform.</p><p>We are happy to have you on board. Click on the link below and create your account and you will have access to the system!</p><p><a href="https://thebruingroup-recruitment.com/signup">Create your account</a></p>`
    
    // Compile variables
    html = html.replace(/{{name}}/g, payload.full_name || 'there')

    // The invitee is already on the allowlist at this point, so a send failure
    // does not undo the invite — but it must not be silent. Resend reports API
    // errors via the returned `error` (not a throw), so check both paths and
    // surface the message to the caller as a soft warning (HTTP 200) rather than
    // a bare 204 that hides the failure.
    let sendError: string | null = null
    try {
      const { error: resendError } = await resend.emails.send({
        from: 'The Bruin Group <noreply@thebruingroup-recruitment.com>',
        to: payload.email.toLowerCase(),
        subject,
        html,
      })
      if (resendError) sendError = resendError.message || String(resendError)
    } catch (e: any) {
      sendError = e?.message || String(e)
    }

    if (sendError) {
      console.error('Failed to send invite email to', payload.email, '-', sendError)
      return c.json(
        {
          warning: `Invite saved, but the notification email could not be sent: ${sendError}`,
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
