import { interpolate, sendEmail, sendEmailBatch, type EmailPayload } from './email'
import { STAGE_LABELS } from './labels'

/**
 * Decision emails: which template a candidate gets, how it's filled in, and how
 * a batch of them goes out through Resend. The routes decide who is emailed;
 * this module turns that list into sent mail and reports what happened.
 */

export interface EmailTemplateBody {
  subject: string
  html_body: string
  text_body?: string | null
}

/** Used when neither the cycle nor the global set has a template of the type. */
export const DEFAULT_EMAIL_TEMPLATES: Record<string, EmailTemplateBody> = {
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

/** Rounds whose advancing candidates are being admitted rather than invited onward. */
const ADMISSION_ROUNDS = new Set(['group_showcase', 'final_round', 'decision'])

/** The template a candidate advancing out of `stage` receives: an invitation to the next round, or admission. */
export function advancingTemplateType(stage: string): string {
  if (stage === 'coffee_chat') return 'group_showcase'
  if (ADMISSION_ROUNDS.has(stage)) return 'accepted'
  return 'coffee_chat'
}

/**
 * The template for a candidate's own recorded decision: rejected or admitted,
 * or else an invitation to the round they now sit in. Null when there is
 * nothing to tell them (e.g. a withdrawn application).
 */
export function decisionTemplateType(status: string, stage: string): string | null {
  if (status === 'rejected') return 'rejected'
  if (status === 'accepted') return 'accepted'
  if (status === 'advanced' || status === 'in_progress') {
    if (stage === 'coffee_chat') return 'coffee_chat'
    if (stage === 'group_showcase' || stage === 'final_round') return 'group_showcase'
  }
  return null
}

/** Whether advancing out of `stage` means admission (the status the email reports). */
export function isAdmissionRound(stage: string): boolean {
  return ADMISSION_ROUNDS.has(stage)
}

/** The first of an override, the cycle's (or global) template, and the default, for `type`. */
export function resolveTemplate(
  templates: Map<string, EmailTemplateBody>,
  type: string | null,
  override?: EmailTemplateBody | null,
): EmailTemplateBody | null {
  if (override) return override
  if (!type) return null
  return templates.get(type) || DEFAULT_EMAIL_TEMPLATES[type] || null
}

/** True when `email` could plausibly receive mail. */
export function hasDeliverableAddress(email: string | null): email is string {
  return Boolean(email && email.trim() && email.includes('@'))
}

/**
 * Fill a template in for one candidate. The HTML body escapes what it
 * substitutes; the subject and plain-text body do not, since neither is HTML.
 */
export function renderDecisionEmail(
  template: EmailTemplateBody,
  to: string,
  candidate: { first_name: string | null; last_name: string | null; full_name: string | null; stage: string },
  status: string,
  cycleName: string,
): EmailPayload {
  const context = {
    first_name: candidate.first_name || '',
    last_name: candidate.last_name || '',
    full_name: candidate.full_name || '',
    stage: STAGE_LABELS[candidate.stage as keyof typeof STAGE_LABELS] || candidate.stage,
    status,
    cycle_name: cycleName,
  }
  return {
    to,
    subject: interpolate(template.subject, context, { escapeHtml: false }),
    html: interpolate(template.html_body, context, { escapeHtml: true }),
    text: template.text_body ? interpolate(template.text_body, context, { escapeHtml: false }) : undefined,
  }
}

/** One email to send, and the audit note recorded against the application once it's delivered. */
export interface OutgoingDecisionEmail {
  appId: string
  message: EmailPayload
  note: string
}

/** Resend's batch endpoint takes up to 100 messages. */
const BATCH_SIZE = 100

/**
 * Maximum email chunks in flight at once.
 *
 * Sending every chunk concurrently trips Resend's per-second rate limit and
 * eats into the Worker's outbound subrequest budget — and because a rejected
 * batch falls back to one request per recipient, a rate-limit failure
 * amplifies itself. A small window keeps most of the parallel speedup without
 * that cliff.
 */
const CHUNK_CONCURRENCY = 4

/**
 * Send `emails` in batches, falling back to one request per recipient when a
 * batch is refused, and hand each chunk's delivered emails to `record` (one
 * write per chunk rather than per recipient). A chunk that fails outside the
 * per-send handling counts every email in it as an error, since none can be
 * assumed delivered.
 */
export async function deliverDecisionEmails(
  apiKey: string,
  emails: OutgoingDecisionEmail[],
  record: (delivered: { appId: string; note: string }[]) => Promise<void>,
): Promise<{ sent: number; errors: number }> {
  const chunks: OutgoingDecisionEmail[][] = []
  for (let i = 0; i < emails.length; i += BATCH_SIZE) chunks.push(emails.slice(i, i + BATCH_SIZE))

  const results = await mapWithConcurrency(chunks, CHUNK_CONCURRENCY, async (chunk) => {
    let delivered = chunk
    let errors = 0

    const batch = await sendEmailBatch(apiKey, chunk.map((e) => e.message))
    if (!batch.success) {
      console.error(`Batch send failed: ${batch.error}. Falling back to individual sends.`)
      delivered = []
      for (const email of chunk) {
        const single = await sendEmail(apiKey, email.message)
        if (single.success) {
          delivered.push(email)
        } else {
          errors++
          console.error(`Failed to send email to ${email.message.to}: ${single.error}`)
        }
      }
    }

    await record(delivered.map((e) => ({ appId: e.appId, note: e.note })))
    return { sent: delivered.length, errors }
  })

  let sent = 0
  let errors = 0
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      sent += r.value.sent
      errors += r.value.errors
    } else {
      errors += chunks[i].length
      console.error('Email chunk failed:', r.reason instanceof Error ? r.reason.message : r.reason)
    }
  })
  return { sent, errors }
}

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
