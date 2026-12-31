import type { Bindings, FormSavePayload } from '../types'
import type { Actor } from '../authz/actor'
import { requireAdmin } from '../authz/policies'
import { checkForm } from '../lib/formLayout'
import { serviceClient } from './client'
import { refusal } from './refusal'

/**
 * The questions on a cycle's application form, in order. Anyone signed in — the
 * applicant form renders them. How they are reviewed (is_scored, blind_visible)
 * is left out; the builder reads that from readForm.
 */
export async function listQuestions(env: Bindings, _actor: Actor, cycleId: string) {
  const { data, error } = await serviceClient(env)
    .from('questions')
    .select('id, cycle_id, key, position, prompt, help_text, is_required, word_limit, type, options')
    .eq('cycle_id', cycleId)
    .is('archived_at', null)
    .order('position', { ascending: true })
  if (error) throw new Error(`questions read failed: ${error.message}`)
  return data ?? []
}

/** The form as the builder edits it: archived questions, which are answered, and how many applied (admin only). */
export async function readForm(env: Bindings, actor: Actor, cycleId: string) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).rpc('read_application_form', { p_cycle: cycleId })
  if (error) throw refusal('read form', error)
  return data
}

/**
 * Save a cycle's whole application form in one transaction (admin only). Questions
 * left out are deleted, or archived if anyone has answered them.
 */
export async function saveForm(env: Bindings, actor: Actor, cycleId: string, form: FormSavePayload) {
  requireAdmin(actor)
  const fieldConfig = checkForm(form)
  const { error } = await serviceClient(env).rpc('save_application_form', {
    p_cycle: cycleId,
    p_layout: { steps: form.steps, help: form.help },
    p_field_config: fieldConfig,
    p_questions: form.questions,
    p_seen: form.seen_version ?? null,
  })
  if (error) throw refusal('save form', error)
  return readForm(env, actor, cycleId)
}
