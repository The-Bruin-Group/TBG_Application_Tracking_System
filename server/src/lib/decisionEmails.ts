import type { Bindings, NotifyRoundCandidatesPayload, Stage } from '../types'
import type { Actor } from '../authz/actor'
import { cycleName as loadCycleName, loadNotifyTargets, recordNotified, type NotifyTarget } from '../data/deliberation'
import { chunks } from '../data/shape'
import { templatesForCycle } from '../data/templates'
import { HttpError } from '../authz/errors'
import { EMAIL_BATCH_SIZE, EMAIL_VARIABLES, emailHtml, interpolate, sendEmail, sendEmailBatch, unknownVariables, type EmailPayload } from './email'
import { STAGE_LABELS, decisionIn, decisionRound, type Decision } from './stages'

/** One candidate's email, and the note its audit event will carry. */
interface PreparedEmail {
  appId: string
  note: string
  decision: Decision
  emailPayload: EmailPayload
}

/** Fill a template in for one candidate. Only the HTML body escapes values. */
function renderEmail(
  template: { subject: string; html_body: string; text_body?: string | null },
  app: NotifyTarget & { email: string },
  status: string,
  cycleName: string,
): EmailPayload {
  const context: Record<(typeof EMAIL_VARIABLES)[number], string> = {
    first_name: app.first_name || '',
    last_name: app.last_name || '',
    full_name: app.full_name || '',
    stage: STAGE_LABELS[app.stage as Stage] || app.stage,
    status,
    cycle_name: cycleName,
  }
  return {
    to: app.email,
    subject: interpolate(template.subject, context, { escapeHtml: false }),
    html: interpolate(template.html_body, context, { escapeHtml: true }),
    text: template.text_body ? interpolate(template.text_body, context, { escapeHtml: false }) : undefined,
  }
}

const hasUsableEmail = (app: NotifyTarget): app is NotifyTarget & { email: string } =>
  !!app.email && !!app.email.trim() && app.email.includes('@')

/** Which template an advancing candidate gets at the end of a round. */
function advancingTemplateType(stage: Stage): string {
  if (stage === 'application') return 'coffee_chat'
  if (stage === 'coffee_chat') return 'group_showcase'
  return 'accepted'
}

/**
 * Work out every email a round's send would produce, and why anyone is left out.
 * The preview and the send both come from here, so they cannot disagree. A 422 if
 * a template about to be used has a variable that does not exist.
 */
async function planRoundEmails(env: Bindings, actor: Actor, payload: NotifyRoundCandidatesPayload) {
  const asked = new Map<string, Decision>()
  for (const id of payload.advancing_app_ids) asked.set(id, 'advancing')
  for (const id of payload.rejected_app_ids) asked.set(id, 'rejected')

  const round = decisionRound(payload.stage)
  const apps = await loadNotifyTargets(env, actor, [...asked.keys()], payload.stage)
  const prepared: PreparedEmail[] = []
  // Emailed a different decision for this round before, so this one corrects it.
  let corrected = 0
  const left = {
    already_notified: 0,
    no_email: 0,
    // Deleted, withdrawn, or decided differently since the page loaded.
    changed: asked.size - apps.length,
  }

  const cycleId = payload.cycle_id ?? apps[0]?.cycle_id
  if (!cycleId) return { round, prepared, corrected, left }
  const [cycleName, templates] = await Promise.all([
    loadCycleName(env, actor, cycleId),
    templatesForCycle(env, actor, cycleId),
  ])
  const templateFor = {
    advancing: payload.advancing_template_override ?? templates.get(advancingTemplateType(payload.stage))!,
    rejected: payload.rejected_template_override ?? templates.get('rejected')!,
  }
  const advancedStatus = round === 'group_showcase' ? 'Accepted' : 'Advanced'

  for (const app of apps) {
    const decision = asked.get(app.id)!
    if (app.cycle_id !== cycleId || decisionIn(payload.stage, app) !== decision) left.changed++
    else if (payload.skip_already_notified && app.notified) left.already_notified++
    else if (!hasUsableEmail(app)) left.no_email++
    else {
      if (app.told_decision) corrected++
      prepared.push({
        appId: app.id,
        note: `Decision email sent (${decision}) for round ${payload.stage} via Resend`,
        decision,
        emailPayload: renderEmail(templateFor[decision], app, decision === 'advancing' ? advancedStatus : 'Rejected', cycleName),
      })
    }
  }
  for (const decision of ['advancing', 'rejected'] as const) {
    if (!prepared.some((p) => p.decision === decision)) continue
    const { subject, html_body, text_body } = templateFor[decision]
    const unknown = unknownVariables(subject, html_body, text_body)
    if (unknown.length > 0) {
      const which = decision === 'rejected' ? 'rejection' : 'acceptance or invite'
      throw new HttpError(422, `The ${which} email uses ${unknown.join(', ')}, which isn’t a variable. Fix it on the Emails page before sending.`)
    }
  }
  return { round, prepared, corrected, left }
}

/** The first email of each kind exactly as it would go out, and the counts (admin only). */
export async function previewRoundEmails(env: Bindings, actor: Actor, payload: NotifyRoundCandidatesPayload) {
  const { prepared, corrected, left } = await planRoundEmails(env, actor, payload)
  const first = (decision: Decision) => {
    const email = prepared.find((p) => p.decision === decision)?.emailPayload
    return email ? { to: email.to, subject: email.subject, html: emailHtml(email) } : null
  }
  return { to_send: prepared.length, corrected, ...left, advancing: first('advancing'), rejected: first('rejected') }
}

/** Send a round's decision emails and record each one (admin only). */
export async function sendRoundEmails(env: Bindings, actor: Actor, resendApiKey: string, payload: NotifyRoundCandidatesPayload) {
  const { round, prepared, left } = await planRoundEmails(env, actor, payload)
  const result = await sendAndRecord(env, actor, resendApiKey, round, prepared)
  return { ...result, ...left, skipped: left.already_notified + left.no_email + left.changed }
}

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

/**
 * Send prepared emails in batches and record each one delivered. A batch that
 * fails is retried one recipient at a time.
 */
async function sendAndRecord(env: Bindings, actor: Actor, resendApiKey: string, round: Stage, prepared: PreparedEmail[]) {
  const record = (items: PreparedEmail[]) =>
    recordNotified(env, actor, round, items.map(({ appId, note, decision }) => ({ appId, note, decision })))

  const batches = chunks(prepared, EMAIL_BATCH_SIZE)
  const results = await mapWithConcurrency(batches, EMAIL_CHUNK_CONCURRENCY, async (batch) => {
    const batchResult = await sendEmailBatch(resendApiKey, batch.map((item) => item.emailPayload))
    if (batchResult.success) {
      return { sent: batch.length, errors: 0, unrecorded: (await record(batch)) ? 0 : batch.length }
    }

    console.error(`Batch send failed: ${batchResult.error}. Falling back to individual sends.`)
    const delivered: PreparedEmail[] = []
    for (const item of batch) {
      const singleResult = await sendEmail(resendApiKey, item.emailPayload)
      if (singleResult.success) delivered.push(item)
      else console.error(`Failed to send email to ${item.emailPayload.to}: ${singleResult.error}`)
    }
    // One write for the batch's deliveries rather than one per recipient.
    const recorded = await record(delivered)
    return { sent: delivered.length, errors: batch.length - delivered.length, unrecorded: recorded ? 0 : delivered.length }
  })

  let sent = 0
  let errors = 0
  let unrecorded = 0
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      sent += r.value.sent
      errors += r.value.errors
      unrecorded += r.value.unrecorded
    } else {
      // The batch threw outside the per-send error handling, so nothing in it
      // can be assumed delivered.
      errors += batches[i].length
      console.error('Email chunk failed:', r.reason instanceof Error ? r.reason.message : r.reason)
    }
  })
  return { sent, errors, unrecorded }
}
