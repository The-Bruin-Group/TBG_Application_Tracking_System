import { Hono } from 'hono'
import type { AppContext } from '../types'
import {
  DeliberationAdvanceSchema,
  DeliberationResetSchema,
  DeliberationStatusSchema,
  NotifyCandidatesSchema,
  NotifyRoundCandidatesSchema,
} from '../types'
import { authMiddleware, requireAdminMiddleware } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'
import { readBody } from '../lib/http'
import { interpolate, sendEmailBatch, sendEmail } from '../lib/email'

const router = new Hono<AppContext>()

/**
 * Maximum email chunks in flight at once.
 *
 * Sending every chunk concurrently trips Resend's per-second rate limit and
 * eats into the Worker's outbound subrequest budget — and because a rejected
 * batch falls back to one request per recipient, a rate-limit failure
 * amplifies itself. A small window keeps most of the parallel speedup without
 * that cliff.
 */
const EMAIL_CHUNK_CONCURRENCY = 4

/**
 * Run `task` over `items` with at most `limit` running concurrently, in order.
 * A task that throws is captured rather than aborting the run, so emails that
 * already went out still get counted and recorded.
 */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  task: (item: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results = new Array<PromiseSettledResult<R>>(items.length)
  let next = 0

  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (let i = next++; i < items.length; i = next++) {
      try {
        results[i] = { status: 'fulfilled', value: await task(items[i]) }
      } catch (reason) {
        results[i] = { status: 'rejected', reason }
      }
    }
  })

  await Promise.all(workers)
  return results
}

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

const DEFAULT_EMAIL_TEMPLATES: Record<string, { subject: string; html_body: string; text_body?: string }> = {
  coffee_chat: {
    subject: 'Invitation to TBG Coffee Chats',
    html_body: '<p>Dear {{first_name}},</p><p>Congratulations! We are excited to invite you to the Coffee Chat round for {{cycle_name}}.</p>',
  },
  group_showcase: {
    subject: 'Invitation to Group Showcase & Final Round',
    html_body: '<p>Dear {{first_name}},</p><p>Congratulations! We are thrilled to invite you to the Group Showcase and Final Round for {{cycle_name}}.</p>',
  },
  accepted: {
    subject: 'Welcome to The Bruin Group!',
    html_body: '<p>Dear {{first_name}},</p><p>Congratulations! We are delighted to offer you admission to The Bruin Group for {{cycle_name}}.</p>',
  },
  rejected: {
    subject: 'Update regarding your application to The Bruin Group',
    html_body: '<p>Dear {{first_name}},</p><p>Thank you very much for your interest in The Bruin Group and for participating in {{cycle_name}}. While we were impressed by your background, we are unfortunately unable to offer you a spot at this time due to class size constraints.</p><p>We wish you the very best in all your future endeavors.</p>',
  },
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

  const { data: templates, error: tplError } = await supabase
    .from('email_templates')
    .select('*')
    .or(`cycle_id.eq.${cycleId},cycle_id.is.null`)

  if (tplError) {
    console.warn('Failed to fetch custom templates, falling back to defaults:', tplError.message)
  }

  const templateMap = new Map<string, any>()
  for (const t of (templates || []).filter((t: any) => !t.cycle_id)) {
    templateMap.set(t.template_type, t)
  }
  for (const t of (templates || []).filter((t: any) => t.cycle_id === cycleId)) {
    templateMap.set(t.template_type, t)
  }

  let successCount = 0
  let skipCount = 0
  let errCount = 0

  const prepared: Array<{
    appId: string
    stage: string
    emailPayload: { to: string; subject: string; html: string; text?: string }
  }> = []

  for (const app of apps) {
    if (!app.email || !app.email.trim() || !app.email.includes('@')) {
      skipCount++
      continue
    }

    if (app.status === 'in_progress' && app.stage === 'application') {
      skipCount++
      continue // No decision made yet
    }

    let templateType: string | null = null
    if (app.status === 'rejected') templateType = 'rejected'
    else if (app.status === 'accepted') templateType = 'accepted'
    else if (app.status === 'advanced' || app.status === 'in_progress' || app.status === 'decision') {
      if (app.stage === 'coffee_chat') templateType = 'coffee_chat'
      else if (app.stage === 'group_showcase' || app.stage === 'final_round') templateType = 'group_showcase'
    }

    const template = (templateType && templateMap.get(templateType)) || (templateType && DEFAULT_EMAIL_TEMPLATES[templateType])
    if (!template) {
      skipCount++
      continue
    }

    const context = {
      first_name: app.first_name || '',
      last_name: app.last_name || '',
      full_name: app.full_name || '',
      stage: STAGE_LABELS[app.stage] || app.stage,
      status: STATUS_LABELS[app.status] || app.status,
      cycle_name: cycleName,
    }

    const subject = interpolate(template.subject, context, { escapeHtml: false })
    const htmlBody = interpolate(template.html_body, context, { escapeHtml: true })
    const textBody = template.text_body ? interpolate(template.text_body, context, { escapeHtml: false }) : undefined

    prepared.push({
      appId: app.id,
      stage: app.stage,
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
  const user = c.get('user')
  const actorId = user?.id || null

  const chunks: (typeof prepared)[] = []
  for (let i = 0; i < prepared.length; i += BATCH_SIZE) {
    chunks.push(prepared.slice(i, i + BATCH_SIZE))
  }

  const results = await mapWithConcurrency(chunks, EMAIL_CHUNK_CONCURRENCY, async (chunk) => {
    const emailPayloads = chunk.map((item) => item.emailPayload)
    const chunkAppIds = chunk.map((item) => item.appId)

    const batchResult = await sendEmailBatch(resendApiKey, emailPayloads)

    if (batchResult.success) {
      const now = new Date().toISOString()
      const { error: updateErr } = await supabase
        .from('applications')
        .update({ decision_notified_at: now })
        .in('id', chunkAppIds)
      if (updateErr) {
        console.error('Failed to update decision_notified_at:', updateErr.message)
      }

      const eventRows = chunk.map((item) => ({
        application_id: item.appId,
        actor_id: actorId,
        note: `Decision email sent for stage ${item.stage} via Resend`,
      }))
      const { error: eventErr } = await supabase.from('application_events').insert(eventRows)
      if (eventErr) {
        console.error('Failed to insert audit events:', eventErr.message)
      }
      return { success: chunk.length, errors: 0 }
    } else {
      console.error(`Batch send failed: ${batchResult.error}. Falling back to individual sends.`)
      let localSuccessCount = 0
      let localErrCount = 0
      for (const item of chunk) {
        const singleResult = await sendEmail(resendApiKey, item.emailPayload)
        if (singleResult.success) {
          localSuccessCount++
          const now = new Date().toISOString()
          await supabase
            .from('applications')
            .update({ decision_notified_at: now })
            .eq('id', item.appId)

          const { error: eventErr } = await supabase.from('application_events').insert({
            application_id: item.appId,
            actor_id: actorId,
            note: `Decision email sent for stage ${item.stage} via Resend`,
          })
          if (eventErr) {
            console.error('Failed to insert audit event:', eventErr.message)
          }
        } else {
          localErrCount++
          console.error(`Failed to send email to ${item.emailPayload.to}: ${singleResult.error}`)
        }
      }
      return { success: localSuccessCount, errors: localErrCount }
    }
  })

  results.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      successCount += r.value.success
      errCount += r.value.errors
    } else {
      // The chunk threw outside the per-send error handling, so nothing in it
      // can be assumed delivered.
      errCount += chunks[i].length
      console.error('Email chunk failed:', r.reason instanceof Error ? r.reason.message : r.reason)
    }
  })

  return c.json({ success: true, sent: successCount, skipped: skipCount, errors: errCount })
})

/**
 * POST /api/deliberation/notify-round: Send decision emails for a closed round (admin only).
 */
router.post('/notify-round', async (c) => {
  const supabase = getSupabaseClient(c.env, c.get('token'))
  const resendApiKey = c.env.RESEND_API_KEY

  if (!resendApiKey) {
    return c.json({ detail: 'Email notifications are not configured (missing RESEND_API_KEY).' }, 500)
  }

  const [payload, err] = await readBody(c, NotifyRoundCandidatesSchema)
  if (err) return err

  const advancingIds = payload.advancing_app_ids || []
  const rejectedIds = payload.rejected_app_ids || []
  const allIds = Array.from(new Set([...advancingIds, ...rejectedIds]))

  if (allIds.length === 0) {
    return c.json({ success: true, sent: 0, skipped: 0, errors: 0 })
  }

  const { data: apps, error: fetchError } = await supabase
    .from('applications')
    .select('id, cycle_id, email, first_name, last_name, full_name, status, stage, decision_notified_at')
    .in('id', allIds)

  if (fetchError || !apps) {
    return c.json({ detail: 'Failed to load applications for round notification.' }, 422)
  }

  let skipCount = 0
  let errCount = 0
  const foundIds = new Set(apps.map((a) => a.id))
  const missingCount = allIds.filter((id) => !foundIds.has(id)).length
  skipCount += missingCount

  const cycleId = payload.cycle_id || (apps.length > 0 ? apps[0].cycle_id : null)
  if (!cycleId) return c.json({ success: true, sent: 0, skipped: skipCount, errors: 0 })

  const { data: cycleData } = await supabase.from('cycles').select('name').eq('id', cycleId).single()
  const cycleName = cycleData?.name || 'TBG Recruitment'

  // Fetch both cycle-specific templates and global templates
  const { data: templates, error: tplError } = await supabase
    .from('email_templates')
    .select('*')
    .or(`cycle_id.eq.${cycleId},cycle_id.is.null`)

  if (tplError) {
    console.warn('Failed to fetch custom templates, falling back to defaults:', tplError.message)
  }

  const templateMap = new Map<string, any>()
  for (const t of (templates || []).filter((t: any) => !t.cycle_id)) {
    templateMap.set(t.template_type, t)
  }
  for (const t of (templates || []).filter((t: any) => t.cycle_id === cycleId)) {
    templateMap.set(t.template_type, t)
  }

  let advancingTemplateType = 'coffee_chat'
  if (payload.stage === 'coffee_chat') {
    advancingTemplateType = 'group_showcase'
  } else if (payload.stage === 'group_showcase' || payload.stage === 'final_round' || payload.stage === 'decision') {
    advancingTemplateType = 'accepted'
  }

  const advancingTemplate =
    payload.advancing_template_override ||
    templateMap.get(advancingTemplateType) ||
    DEFAULT_EMAIL_TEMPLATES[advancingTemplateType]

  const rejectedTemplate =
    payload.rejected_template_override ||
    templateMap.get('rejected') ||
    DEFAULT_EMAIL_TEMPLATES['rejected']

  const advancingSet = new Set(advancingIds)
  const rejectedSet = new Set(rejectedIds)

  let successCount = 0

  const prepared: Array<{
    appId: string
    emailPayload: { to: string; subject: string; html: string; text?: string }
    decisionType: 'advancing' | 'rejected'
  }> = []

  const isAcceptedStage = ['group_showcase', 'final_round', 'decision'].includes(payload.stage)

  for (const app of apps) {
    if (payload.cycle_id && app.cycle_id !== payload.cycle_id) {
      skipCount++
      continue
    }

    if (payload.skip_already_notified && app.decision_notified_at) {
      skipCount++
      continue
    }

    if (!app.email || !app.email.trim() || !app.email.includes('@')) {
      skipCount++
      errCount++
      continue
    }

    const isAdvancing = advancingSet.has(app.id)
    const isRejected = rejectedSet.has(app.id)

    if (!isAdvancing && !isRejected) {
      skipCount++
      continue
    }

    const activeTemplate = isAdvancing ? advancingTemplate : rejectedTemplate
    if (!activeTemplate) {
      skipCount++
      continue
    }

    const context = {
      first_name: app.first_name || '',
      last_name: app.last_name || '',
      full_name: app.full_name || '',
      stage: STAGE_LABELS[app.stage] || app.stage,
      status: isAdvancing ? (isAcceptedStage ? 'Accepted' : 'Advanced') : 'Rejected',
      cycle_name: cycleName,
    }

    const subject = interpolate(activeTemplate.subject, context, { escapeHtml: false })
    const htmlBody = interpolate(activeTemplate.html_body, context, { escapeHtml: true })
    const textBody = activeTemplate.text_body
      ? interpolate(activeTemplate.text_body, context, { escapeHtml: false })
      : undefined

    prepared.push({
      appId: app.id,
      emailPayload: {
        to: app.email,
        subject,
        html: htmlBody,
        text: textBody,
      },
      decisionType: isAdvancing ? 'advancing' : 'rejected',
    })
  }

  const BATCH_SIZE = 100
  const user = c.get('user')
  const actorId = user?.id || null

  const chunks: (typeof prepared)[] = []
  for (let i = 0; i < prepared.length; i += BATCH_SIZE) {
    chunks.push(prepared.slice(i, i + BATCH_SIZE))
  }

  const results = await mapWithConcurrency(chunks, EMAIL_CHUNK_CONCURRENCY, async (chunk) => {
    const emailPayloads = chunk.map((item) => item.emailPayload)
    const chunkAppIds = chunk.map((item) => item.appId)

    const batchResult = await sendEmailBatch(resendApiKey, emailPayloads)

    if (batchResult.success) {
      const now = new Date().toISOString()
      const { error: updateErr } = await supabase
        .from('applications')
        .update({ decision_notified_at: now })
        .in('id', chunkAppIds)
      if (updateErr) {
        console.error('Failed to update decision_notified_at:', updateErr.message)
      }

      const eventRows = chunk.map((item) => ({
        application_id: item.appId,
        actor_id: actorId,
        note: `Decision email sent (${item.decisionType}) for round ${payload.stage} via Resend`,
      }))
      const { error: eventErr } = await supabase.from('application_events').insert(eventRows)
      if (eventErr) {
        console.error('Failed to insert audit events:', eventErr.message)
      }
      return { success: chunk.length, errors: 0 }
    } else {
      console.error(`Batch send failed: ${batchResult.error}. Falling back to individual sends.`)
      let localSuccessCount = 0
      let localErrCount = 0
      for (const item of chunk) {
        const singleResult = await sendEmail(resendApiKey, item.emailPayload)
        if (singleResult.success) {
          localSuccessCount++
          const now = new Date().toISOString()
          await supabase
            .from('applications')
            .update({ decision_notified_at: now })
            .eq('id', item.appId)

          const { error: eventErr } = await supabase.from('application_events').insert({
            application_id: item.appId,
            actor_id: actorId,
            note: `Decision email sent (${item.decisionType}) for round ${payload.stage} via Resend`,
          })
          if (eventErr) {
            console.error('Failed to insert audit event:', eventErr.message)
          }
        } else {
          localErrCount++
          console.error(`Failed to send email to ${item.emailPayload.to}: ${singleResult.error}`)
        }
      }
      return { success: localSuccessCount, errors: localErrCount }
    }
  })

  results.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      successCount += r.value.success
      errCount += r.value.errors
    } else {
      // The chunk threw outside the per-send error handling, so nothing in it
      // can be assumed delivered.
      errCount += chunks[i].length
      console.error('Email chunk failed:', r.reason instanceof Error ? r.reason.message : r.reason)
    }
  })

  return c.json({ success: true, sent: successCount, skipped: skipCount, errors: errCount })
})

export default router
