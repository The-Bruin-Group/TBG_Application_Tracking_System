import { Hono } from 'hono'
import type { AppContext } from '../types'
import {
  DeliberationAdvanceSchema,
  DeliberationResetSchema,
  DeliberationStatusSchema,
  NotifyCandidatesSchema,
} from '../types'
import { authMiddleware, requireAdminMiddleware } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'
import { readBody } from '../lib/http'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)
router.use('*', requireAdminMiddleware)

/**
 * POST /api/deliberation/advance: Batch advance candidates (admin only).
 */
router.post('/advance', async (c) => {
  const supabase = getSupabaseClient(c.env, c.get('token'))

  const [payload, err] = await readBody(c, DeliberationAdvanceSchema)
  if (err) return err

  const { error: rpcError } = await supabase.rpc('batch_advance_candidates', {
    p_app_ids: payload.app_ids,
    p_target_stage: payload.target_stage,
  })

  if (rpcError) {
    return c.json({ detail: rpcError.message }, 422)
  }

  return c.json({ success: true })
})

/**
 * POST /api/deliberation/status: Batch set candidate status (admin only).
 */
router.post('/status', async (c) => {
  const supabase = getSupabaseClient(c.env, c.get('token'))

  const [payload, err] = await readBody(c, DeliberationStatusSchema)
  if (err) return err

  const { error: rpcError } = await supabase.rpc('batch_set_candidate_status', {
    p_app_ids: payload.app_ids,
    p_status: payload.status,
    p_note: payload.note,
  })

  if (rpcError) {
    return c.json({ detail: rpcError.message }, 422)
  }

  return c.json({ success: true })
})

/**
 * POST /api/deliberation/reset: Reset candidate status (admin only).
 */
router.post('/reset', async (c) => {
  const supabase = getSupabaseClient(c.env, c.get('token'))

  const [payload, err] = await readBody(c, DeliberationResetSchema)
  if (err) return err

  const { error: rpcError } = await supabase.rpc('reset_candidate_stage_status', {
    p_app_id: payload.app_id,
    p_stage: payload.stage,
  })

  if (rpcError) {
    return c.json({ detail: rpcError.message }, 422)
  }

  return c.json({ success: true })
})

/**
 * POST /api/deliberation/notify: Send decision emails via Resend (admin only).
 */
router.post('/notify', async (c) => {
  const supabase = getSupabaseClient(c.env, c.get('token'))
  const resendApiKey = c.env.RESEND_API_KEY

  if (!resendApiKey) {
    return c.json({ detail: 'Email notifications are not configured (missing RESEND_API_KEY).' }, 500)
  }

  const [payload, err] = await readBody(c, NotifyCandidatesSchema)
  if (err) return err

  const { data: apps, error: fetchError } = await supabase
    .from('applications')
    .select('id, email, first_name, status, stage, decision_notified_at')
    .in('id', payload.app_ids)

  if (fetchError || !apps) {
    return c.json({ detail: 'Failed to load applications for notification.' }, 422)
  }

  // To avoid circular dependencies, use a relative import for the email service
  // Or simply import it at the top level. We can use dynamic import if needed, but top level is fine.
  // We'll add the import to the top of the file in the next replace_file_content call.
  const { getEmailContent, sendEmail } = await import('../lib/email.js')

  let successCount = 0
  let skipCount = 0
  let errCount = 0

  for (const app of apps) {
    // We optionally skip if already notified, but usually admins might want to resend,
    // or we only skip if they haven't been given a decision yet.
    if (app.status === 'in_progress' && app.stage === 'application') {
      skipCount++
      continue // No decision made yet
    }

    const emailContent = getEmailContent({
      status: app.status as any,
      stage: app.stage as any
    })

    if (!emailContent) {
      skipCount++
      continue
    }

    const result = await sendEmail(resendApiKey, {
      to: app.email,
      subject: emailContent.subject,
      html: emailContent.html,
      text: emailContent.text
    })

    if (result.success) {
      successCount++
      // Update notified_at
      await supabase
        .from('applications')
        .update({ decision_notified_at: new Date().toISOString() })
        .eq('id', app.id)
    } else {
      errCount++
      console.error(`Failed to send email to ${app.email}: ${result.error}`)
    }
  }

  return c.json({ success: true, sent: successCount, skipped: skipCount, errors: errCount })
})

export default router
