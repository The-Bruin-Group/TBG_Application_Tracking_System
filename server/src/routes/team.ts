import { Hono } from 'hono'
import type { AppContext } from '../types'
import { NameSchema, SignedUrlsSchema, TeamInviteSchema, TeamQuerySchema, TeamSetRoleSchema } from '../types'
import { signAvatarUrls } from '../data/avatars'
import { z } from 'zod'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { notFound } from '../authz/errors'
import { readBody, readQuery } from '../lib/http'
import { interpolate, sendEmail } from '../lib/email'
import { listAllowlist, listTeamMembers, revokeInvite, saveInvite, setStaffRole, setUserName } from '../data/team'
import { listStaffUsers } from '../data/applicants'
import { findTemplate } from '../data/templates'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)
router.use('*', actorMiddleware)

/** GET /api/team/members?cycle_id&stage — staff with their grading load (staff). */
router.get('/members', async (c) => {
  const [q, err] = readQuery(c, TeamQuerySchema)
  if (err) return err
  return c.json(await listTeamMembers(c.env, c.get('actor'), q.cycle_id, q.stage))
})

/** GET /api/team/staff — staff ids, names and roles, for resolving reviewers (staff). */
router.get('/staff', async (c) => c.json(await listStaffUsers(c.env, c.get('actor'))))

/** POST /api/team/avatars/signed-urls — colleagues' photos (staff). */
router.post('/avatars/signed-urls', async (c) => {
  const [payload, err] = await readBody(c, SignedUrlsSchema)
  if (err) return err
  return c.json(await signAvatarUrls(c.env, c.get('actor'), payload.paths))
})

/** GET /api/team/allowlist — the staff invites (admin). */
router.get('/allowlist', async (c) => c.json(await listAllowlist(c.env, c.get('actor'))))

/** PATCH /api/team/users/:id/name — correct someone's name (admin). */
router.patch('/users/:id/name', async (c) => {
  const [payload, err] = await readBody(c, NameSchema)
  if (err) return err
  await setUserName(c.env, c.get('actor'), c.req.param('id'), payload.first_name, payload.last_name)
  return c.body(null, 204)
})

/**
 * POST /api/team/invite: Invite staff to allowlist (admin only).
 */
router.post('/invite', async (c) => {
  const actor = c.get('actor')

  const [payload, err] = await readBody(c, TeamInviteSchema)
  if (err) return err

  await saveInvite(c.env, actor, payload)

  // Send the invite email using unified sendEmail
  if (c.env.RESEND_API_KEY) {
    // Fetch global team_invite template
    const template = await findTemplate(c.env, actor, null, 'team_invite')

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
  await revokeInvite(c.env, c.get('actor'), decodeURIComponent(c.req.param('email')))
  return c.body(null, 204)
})

/**
 * PATCH /api/team/roles/:userId: Set role (admin only).
 */
router.patch('/roles/:userId', async (c) => {
  const userId = c.req.param('userId')
  // A malformed id names no user; answer as for a missing one.
  if (!z.string().uuid().safeParse(userId).success) throw notFound('user not found')

  const [payload, err] = await readBody(c, TeamSetRoleSchema)
  if (err) return err

  await setStaffRole(c.env, c.get('actor'), userId, payload.role)
  return c.body(null, 204)
})

export default router
