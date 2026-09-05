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
    .select('id, cycle_id, email, first_name, last_name, full_name, status, stage, decision_notified_at')
    .in('id', payload.app_ids)

  if (fetchError || !apps) {
    return c.json({ detail: 'Failed to load applications for notification.' }, 422)
  }

  // Fetch all templates for this cycle
  // Assuming all candidates in this batch belong to the same cycle (which is standard)
  const cycleId = apps.length > 0 ? apps[0].cycle_id : null
  if (!cycleId) return c.json({ success: true, sent: 0, skipped: 0, errors: 0 })

  const { data: cycleData } = await supabase.from('cycles').select('name').eq('id', cycleId).single()
  const cycleName = cycleData?.name || 'TBG Recruitment'

  const { data: templates } = await supabase
    .from('email_templates')
    .select('*')
    .eq('cycle_id', cycleId)

  const templateMap = new Map((templates || []).map(t => [t.template_type, t]))

  const { interpolate, sendEmailBatch, sendEmail } = await import('../lib/email.js')

  let successCount = 0
  let skipCount = 0
  let errCount = 0

  const prepared: Array<{
    appId: string
    emailPayload: { to: string; subject: string; html: string; text?: string }
  }> = []

  for (const app of apps) {
    if (app.status === 'in_progress' && app.stage === 'application') {
      skipCount++
      continue // No decision made yet
    }

    let templateType = null
    if (app.status === 'rejected') templateType = 'rejected'
    else if (app.status === 'accepted') templateType = 'accepted'
    else if (app.status === 'advanced' || app.status === 'in_progress' || app.status === 'decision') {
      if (app.stage === 'coffee_chat') templateType = 'coffee_chat'
      else if (app.stage === 'group_showcase' || app.stage === 'final_round') templateType = 'group_showcase'
    }

    if (!templateType || !templateMap.has(templateType)) {
      skipCount++
      continue
    }

    const STAGE_LABELS: Record<string, string> = {
      application: 'Application',
      coffee_chat: 'Coffee Chat',
      group_showcase: 'Group Showcase',
      final_round: 'Final Round',
      decision: 'Decision',
    }

    const STATUS_LABELS: Record<string, string> = {
      in_progress: 'In Progress',
      advanced: 'Advanced',
      accepted: 'Accepted',
      rejected: 'Rejected',
      withdrawn: 'Withdrawn',
    }

    const template = templateMap.get(templateType)!
    const context = {
      first_name: app.first_name || '',
      last_name: app.last_name || '',
      full_name: app.full_name || '',
      stage: STAGE_LABELS[app.stage] || app.stage,
      status: STATUS_LABELS[app.status] || app.status,
      cycle_name: cycleName
    }

    const subject = interpolate(template.subject, context, { escapeHtml: false })
    const htmlBody = interpolate(template.html_body, context, { escapeHtml: true })
    const textBody = template.text_body ? interpolate(template.text_body, context, { escapeHtml: false }) : undefined

    prepared.push({
      appId: app.id,
      emailPayload: {
        to: app.email,
        subject,
        html: htmlBody,
        text: textBody,
      },
    })
  }

  // Batch send in chunks of up to 100 emails
  const BATCH_SIZE = 100
  for (let i = 0; i < prepared.length; i += BATCH_SIZE) {
    const chunk = prepared.slice(i, i + BATCH_SIZE)
    const emailPayloads = chunk.map((item) => item.emailPayload)
    const chunkAppIds = chunk.map((item) => item.appId)

    const batchResult = await sendEmailBatch(resendApiKey, emailPayloads)

    if (batchResult.success) {
      successCount += chunk.length
      await supabase
        .from('applications')
        .update({ decision_notified_at: new Date().toISOString() })
        .in('id', chunkAppIds)
    } else {
      console.error(`Batch send failed: ${batchResult.error}. Falling back to individual sends.`)
      // Graceful individual fallback if batch endpoint is rejected or rate-limited
      for (const item of chunk) {
        const singleResult = await sendEmail(resendApiKey, item.emailPayload)
        if (singleResult.success) {
          successCount++
          await supabase
            .from('applications')
            .update({ decision_notified_at: new Date().toISOString() })
            .eq('id', item.appId)
        } else {
          errCount++
          console.error(`Failed to send email to ${item.emailPayload.to}: ${singleResult.error}`)
        }
      }
    }
  }

  return c.json({ success: true, sent: successCount, skipped: skipCount, errors: errCount })
})

export default router
