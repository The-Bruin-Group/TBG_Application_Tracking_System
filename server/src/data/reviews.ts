import type { Bindings, ReviewSavePayload } from '../types'
import type { Actor } from '../authz/actor'
import { HttpError } from '../authz/errors'
import { requirePhase } from '../authz/phase'
import { isAdmin, requireStaff } from '../authz/policies'
import { findApplicationContext } from './applications'
import { serviceClient } from './client'
import { pick } from './shape'

export interface Review {
  id: string
  application_id: string
  reviewer_id: string
  stage: string
  scores: Record<string, number | null>
  note_fields: Record<string, string>
  submitted_at: string | null
}

/**
 * The only columns a review save may set from the request. reviewer_id is
 * absent on purpose — the request schema still accepts it from older clients,
 * and it is always the actor, never the body.
 */
const REVIEW_WRITABLE = ['application_id', 'stage', 'scores'] as const

/**
 * Save (and optionally submit) the actor's own review of one application.
 *
 * Replaces reviews_write_own + protect_review_phase (dropped in stage 3d):
 *   - staff only, and the review is always the actor's own;
 *   - non-admins only while the application's cycle is grading or deliberating
 *     (admins may correct a review in any phase);
 *   - a draft save never clears submitted_at — it is only ever set, on submit.
 */
export async function saveReview(
  env: Bindings,
  actor: Actor,
  input: ReviewSavePayload,
): Promise<Review> {
  requireStaff(actor)

  const app = await findApplicationContext(env, input.application_id)
  if (!isAdmin(actor)) {
    requirePhase(app.cycle, ['grading', 'deliberation'], 'reviews')
  }

  const noteFields: Record<string, string> = {}
  for (const [key, value] of Object.entries(input.note_fields || {})) {
    noteFields[key] = String(value || '').trim()
  }

  const now = new Date().toISOString()
  const row = {
    ...pick(input, REVIEW_WRITABLE),
    scores: input.scores || {},
    note_fields: noteFields,
    reviewer_id: actor.id,
    updated_at: now,
    ...(input.submit ? { submitted_at: now } : {}),
  }

  const { data, error } = await serviceClient(env)
    .from('reviews')
    .upsert(row, { onConflict: 'application_id,reviewer_id,stage' })
    .select('id, application_id, reviewer_id, stage, scores, note_fields, submitted_at')
    .single()

  // The remaining database checks are data rules (score range, foreign keys),
  // so their message is about the input — the same 422 the route always gave.
  if (error) throw new HttpError(422, error.message)

  return {
    id: data.id,
    application_id: data.application_id,
    reviewer_id: data.reviewer_id,
    stage: data.stage,
    scores: data.scores || {},
    note_fields: data.note_fields || {},
    submitted_at: data.submitted_at,
  }
}
