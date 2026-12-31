import type { Bindings, EmailTemplatePayload } from '../types'
import type { Actor } from '../authz/actor'
import { notFound, stale } from '../authz/errors'
import { requireAdmin } from '../authz/policies'
import { serviceClient } from './client'

export interface EmailTemplate {
  id: string
  cycle_id: string | null
  template_type: string
  subject: string
  html_body: string
  text_body: string | null
  updated_at: string
  updated_by: string | null
}

/** Named rather than `*`, so a column added later is not returned by accident. */
const TEMPLATE_COLUMNS = 'id, cycle_id, template_type, subject, html_body, text_body, updated_at, updated_by'

/** What is sent for a type nobody has saved a template for. */
const DEFAULT_EMAIL_TEMPLATES: Record<string, Pick<EmailTemplate, 'subject' | 'html_body'>> = {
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

/** The template a cycle uses for one type; no id if it is the built-in copy. */
type EffectiveTemplate = Pick<EmailTemplate, 'cycle_id' | 'template_type' | 'subject' | 'html_body' | 'text_body'> &
  Partial<EmailTemplate>

const CHANGED = 'This email was changed by someone else since you opened it. Your version is still here.'

/**
 * The template in use for every type: the cycle's own where it has one, then
 * the global one, then the built-in copy. Null for the global ones alone. Admin
 * only. A failed read throws: falling back to the built-in copy would send
 * candidates something the admin never wrote.
 */
export async function templatesForCycle(
  env: Bindings,
  actor: Actor,
  cycleId: string | null,
): Promise<Map<string, EffectiveTemplate>> {
  requireAdmin(actor)

  const query = serviceClient(env).from('email_templates').select(TEMPLATE_COLUMNS)
  const { data, error } = await (cycleId === null
    ? query.is('cycle_id', null)
    : query.or(`cycle_id.eq.${cycleId},cycle_id.is.null`))
  if (error) throw new Error(`template read failed: ${error.message}`)

  const rows = (data ?? []) as EmailTemplate[]
  const byType = new Map<string, EffectiveTemplate>()
  for (const [type, copy] of Object.entries(DEFAULT_EMAIL_TEMPLATES)) {
    byType.set(type, { cycle_id: null, template_type: type, text_body: null, ...copy })
  }
  for (const t of rows.filter((t) => !t.cycle_id)) byType.set(t.template_type, t)
  for (const t of rows.filter((t) => t.cycle_id && t.cycle_id === cycleId)) byType.set(t.template_type, t)
  return byType
}

/**
 * Create or replace one template for a cycle (or the global default).
 *
 * Admin only. The row is built from the URL's cycle and type, the actor, and
 * the three content fields — never by spreading the body, which also carries
 * cycle_id/template_type from older clients.
 *
 * Not a PostgREST upsert: global templates (cycle_id null) are unique only
 * through a partial index, which ON CONFLICT via PostgREST cannot target. So it
 * is look-up-then-write. Whoever saves from an out-of-date page, or loses a race
 * to create the same template, gets a 409 rather than replacing the other's work.
 */
export async function saveTemplate(
  env: Bindings,
  actor: Actor,
  cycleId: string | null,
  templateType: string,
  input: EmailTemplatePayload,
): Promise<EmailTemplate> {
  requireAdmin(actor)
  const db = serviceClient(env)

  let lookup = db.from('email_templates').select('id, updated_at').eq('template_type', templateType)
  lookup = cycleId === null ? lookup.is('cycle_id', null) : lookup.eq('cycle_id', cycleId)
  const { data: existing, error: lookupError } = await lookup.maybeSingle()
  if (lookupError) throw new Error(`template lookup failed: ${lookupError.message}`)
  const seen = input.seen_updated_at
  if (seen !== undefined && seen !== (existing?.updated_at ?? null)) throw stale(CHANGED)

  const row = {
    cycle_id: cycleId,
    template_type: templateType,
    subject: input.subject,
    html_body: input.html_body,
    // An omitted plain-text body clears the stored one, as it always has.
    text_body: input.text_body || null,
    updated_by: actor.id,
    updated_at: new Date().toISOString(),
  }

  const write = () => {
    if (!existing) return db.from('email_templates').insert(row)
    const update = db.from('email_templates').update(row).eq('id', existing.id)
    // Again in the write, for a save that lands between the look-up and here.
    return seen === undefined ? update : update.eq('updated_at', existing.updated_at)
  }
  const { data, error } = await write().select(TEMPLATE_COLUMNS).maybeSingle()

  if (error) {
    if (error.code === '23505') throw stale(CHANGED)
    if (error.code === '23503') throw notFound('cycle not found')
    throw new Error(`template save failed: ${error.message}`)
  }
  if (!data) throw stale(CHANGED)
  return data as EmailTemplate
}
