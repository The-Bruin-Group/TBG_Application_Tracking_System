import type { Bindings } from '../types'
import type { Actor } from '../authz/actor'
import { HttpError } from '../authz/errors'
import { requireAdmin } from '../authz/policies'
import { serviceClient } from './client'

/**
 * A cycle's application questions, in form order. Anyone signed in — the
 * applicant form renders them, and the old questions_read policy was
 * auth.uid() is not null.
 */
export async function listQuestions(env: Bindings, _actor: Actor, cycleId: string) {
  const { data, error } = await serviceClient(env)
    .from('questions')
    .select('id, cycle_id, key, position, prompt, help_text, is_scored, is_required, word_limit, type, options, blind_visible')
    .eq('cycle_id', cycleId)
    .order('position', { ascending: true })
  if (error) throw new Error(`questions read failed: ${error.message}`)
  return data ?? []
}

/** The cycle functions' 22000 is a bad value the admin can fix; the rest is a 500. */
function refusal(what: string, error: { code?: string; message: string }): Error {
  if (error.code === '22000' || error.code === 'P0001') return new HttpError(422, error.message)
  return new Error(`${what} failed: ${error.message}`)
}

/**
 * Save a cycle's whole ordered question set in one call (admin only):
 * save_cycle_questions updates, inserts and deletes to match.
 */
export async function saveQuestions(env: Bindings, actor: Actor, cycleId: string, questions: unknown[]) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).rpc('save_cycle_questions', { p_cycle: cycleId, p_questions: questions })
  if (error) throw refusal('save questions', error)
  return data ?? []
}

/** Replace a cycle's form field configuration (admin only). */
export async function updateFieldConfig(env: Bindings, actor: Actor, cycleId: string, config: Record<string, unknown>) {
  requireAdmin(actor)
  const { error } = await serviceClient(env).rpc('update_cycle_field_config', { p_cycle: cycleId, p_config: config })
  if (error) throw refusal('update field config', error)
}
