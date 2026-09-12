import type { Bindings } from '../types'
import type { Actor } from '../authz/actor'
import { serviceClient } from './client'

/**
 * A cycle's application questions, in form order. Anyone signed in — the
 * applicant form renders them, and the old questions_read policy was
 * auth.uid() is not null.
 */
export async function listQuestions(env: Bindings, _actor: Actor, cycleId: string) {
  const { data, error } = await serviceClient(env)
    .from('questions')
    .select('id, cycle_id, key, position, prompt, help_text, is_scored, is_required, word_limit, type, options')
    .eq('cycle_id', cycleId)
    .order('position', { ascending: true })
  if (error) throw new Error(`questions read failed: ${error.message}`)
  return data ?? []
}
