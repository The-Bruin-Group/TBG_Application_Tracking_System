import type { Bindings, EmailTemplatePayload } from '../types'
import type { Actor } from '../authz/actor'
import { conflict, notFound } from '../authz/errors'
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

/** A cycle's templates, or the global defaults when `cycleId` is null. */
export async function listTemplates(env: Bindings, actor: Actor, cycleId: string | null): Promise<EmailTemplate[]> {
  requireAdmin(actor)

  let query = serviceClient(env).from('email_templates').select(TEMPLATE_COLUMNS)
  query = cycleId === null ? query.is('cycle_id', null) : query.eq('cycle_id', cycleId)

  const { data, error } = await query
  if (error) throw new Error(`template list failed: ${error.message}`)
  return (data ?? []) as EmailTemplate[]
}

/**
 * One template's subject and body, for sending — a cycle's own or the global
 * default when `cycleId` is null. Null when none is stored, so the caller falls
 * back to its built-in copy. Admin only, like every template read.
 */
export async function findTemplate(
  env: Bindings,
  actor: Actor,
  cycleId: string | null,
  templateType: string,
): Promise<Pick<EmailTemplate, 'subject' | 'html_body'> | null> {
  requireAdmin(actor)

  let query = serviceClient(env)
    .from('email_templates')
    .select('subject, html_body')
    .eq('template_type', templateType)
  query = cycleId === null ? query.is('cycle_id', null) : query.eq('cycle_id', cycleId)

  const { data, error } = await query.maybeSingle()
  if (error) throw new Error(`template lookup failed: ${error.message}`)
  return data
}

/**
 * Every template that applies to a cycle, by type: the cycle's own where it has
 * one, the global default otherwise. For sending decision emails. Admin only.
 * A failed read resolves to no templates, so the caller's built-in copy is used.
 */
export async function templatesForCycle(
  env: Bindings,
  actor: Actor,
  cycleId: string,
): Promise<Map<string, EmailTemplate>> {
  requireAdmin(actor)

  const { data, error } = await serviceClient(env)
    .from('email_templates')
    .select(TEMPLATE_COLUMNS)
    .or(`cycle_id.eq.${cycleId},cycle_id.is.null`)

  if (error) console.warn('Failed to fetch custom templates, falling back to defaults:', error.message)

  const rows = (data ?? []) as EmailTemplate[]
  const byType = new Map<string, EmailTemplate>()
  for (const t of rows.filter((t) => !t.cycle_id)) byType.set(t.template_type, t)
  for (const t of rows.filter((t) => t.cycle_id === cycleId)) byType.set(t.template_type, t)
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
 * is look-up-then-write, and two admins creating the same template at the same
 * instant can collide; the loser gets a 409 to reload rather than a raw 500.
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

  let lookup = db.from('email_templates').select('id').eq('template_type', templateType)
  lookup = cycleId === null ? lookup.is('cycle_id', null) : lookup.eq('cycle_id', cycleId)
  const { data: existing, error: lookupError } = await lookup.maybeSingle()
  if (lookupError) throw new Error(`template lookup failed: ${lookupError.message}`)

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

  const { data, error } = existing
    ? await db.from('email_templates').update(row).eq('id', existing.id).select(TEMPLATE_COLUMNS).single()
    : await db.from('email_templates').insert(row).select(TEMPLATE_COLUMNS).single()

  if (error) {
    if (error.code === '23505') throw conflict('this template was just created by someone else — reload and try again')
    if (error.code === '23503') throw notFound('cycle not found')
    throw new Error(`template save failed: ${error.message}`)
  }
  return data as EmailTemplate
}
