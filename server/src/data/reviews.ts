import type { Bindings, ReviewSavePayload } from '../types'
import type { Actor } from '../authz/actor'
import { HttpError, stale } from '../authz/errors'
import { requireCurrentRound, requirePhase } from '../authz/phase'
import { isAdmin, refuseOwnApplication, requireStaff } from '../authz/policies'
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
  updated_at: string
}

const REVIEW_COLUMNS = 'id, application_id, reviewer_id, stage, scores, note_fields, submitted_at, updated_at'

/**
 * The only columns a review save may set from the request. reviewer_id is
 * absent on purpose — the request schema still accepts it from older clients,
 * and it is always the actor, never the body.
 */
const REVIEW_WRITABLE = ['application_id', 'stage', 'scores'] as const

/**
 * The note fields each interview round used to have, in the order they were
 * shown, with the heading each one keeps once merged. Migration
 * 20260915000000_coalesce_round_notes.sql folds existing reviews with this same
 * table; keep the two in step.
 */
export const LEGACY_NOTE_FIELDS: Record<string, [key: string, heading: string][]> = {
  coffee_chat: [
    ['cc_topics', 'What you talked about'],
    ['general', 'What you talked about'],
    ['cc_impressions', 'Impressions & fit'],
    ['fit', 'Impressions & fit'],
    ['cc_flags', 'Concerns / follow-ups'],
  ],
  group_showcase: [
    ['gi_contribution', 'What they did in the group'],
    ['collaboration', 'What they did in the group'],
    ['gi_impressions', 'Impressions'],
    ['problem_solving', 'Impressions'],
    ['gi_flags', 'Concerns / follow-ups'],
  ],
  final_round: [
    ['case_notes', 'Case notes'],
    ['behavioral', 'Behavioral'],
  ],
}

/**
 * Fold a round's old note fields into its one `notes` field. Anything already
 * in `notes` comes first; each old field follows under its heading; empty ones
 * are dropped. Only a tab left open from before the merge still sends the old
 * keys — without this its saves would quietly bring them back, where no screen
 * shows them any more.
 */
export function coalesceNoteFields(stage: string, fields: Record<string, string>): Record<string, string> {
  const legacy = LEGACY_NOTE_FIELDS[stage]
  if (!legacy || !legacy.some(([key]) => key in fields)) return fields

  const out = { ...fields }
  const parts = out.notes ? [out.notes] : []
  for (const [key, heading] of legacy) {
    if (out[key]) parts.push(`${heading}\n${out[key]}`)
    delete out[key]
  }
  out.notes = parts.join('\n\n')
  return out
}

/** Compared by key, since Postgres hands jsonb back in an order of its own. */
function sameFields(a: Record<string, unknown> | null, b: Record<string, unknown>): boolean {
  const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b)])
  return [...keys].every((k) => a?.[k] === b[k])
}

/**
 * Save (and optionally submit) the actor's own review of one application.
 *
 * Replaces reviews_write_own + protect_review_phase (dropped in stage 3d):
 *   - staff only, and the review is always the actor's own;
 *   - never of their own application;
 *   - non-admins only in the round the application's cycle is running, while it
 *     is grading or deliberating (admins may correct a review at any time);
 *   - a draft save never clears submitted_at — it is only ever set, on submit.
 *
 * A save says which version it started from (seen_updated_at), and is refused if
 * the review has been saved since, so one device can't wipe what another wrote.
 */
export async function saveReview(
  env: Bindings,
  actor: Actor,
  input: ReviewSavePayload,
): Promise<Review> {
  requireStaff(actor)

  const app = await findApplicationContext(env, input.application_id)
  refuseOwnApplication(actor, app)
  if (!isAdmin(actor)) {
    requireCurrentRound(app.cycle, input.stage, 'Reviews')
    requirePhase(app.cycle, ['grading', 'deliberation'], 'reviews')
  }

  const trimmed: Record<string, string> = {}
  for (const [key, value] of Object.entries(input.note_fields || {})) {
    trimmed[key] = String(value || '').trim()
  }
  // Folded after validation, so a stale tab's merged note may run past
  // NOTE_MAX_LENGTH; better that than refusing the save and losing the text.
  const noteFields = coalesceNoteFields(input.stage, trimmed)

  const now = new Date().toISOString()
  const row = {
    ...pick(input, REVIEW_WRITABLE),
    scores: input.scores || {},
    note_fields: noteFields,
    reviewer_id: actor.id,
    updated_at: now,
    ...(input.submit ? { submitted_at: now } : {}),
  }

  const reviews = () => serviceClient(env).from('reviews')
  const seen = input.seen_updated_at
  const own = { application_id: input.application_id, reviewer_id: actor.id, stage: input.stage }
  const write = () => {
    // A tab from before the check doesn't say.
    if (seen === undefined) return reviews().upsert(row, { onConflict: 'application_id,reviewer_id,stage' })
    return seen === null ? reviews().insert(row) : reviews().update(row).match(own).eq('updated_at', seen)
  }
  const { data: written, error } = await write().select(REVIEW_COLUMNS).maybeSingle()
  const missed = seen !== undefined && (error?.code === '23505' || (!error && !written))

  // The remaining database checks are data rules (score range, foreign keys),
  // so their message is about the input — the same 422 the route always gave.
  if (error && !missed) throw new HttpError(422, error.message)

  let data = written
  if (missed) {
    const { data: stored, error: readError } = await reviews().select(REVIEW_COLUMNS).match(own).maybeSingle()
    if (readError) throw new Error(`review read failed: ${readError.message}`)
    // The same review again is one whose first answer never got back to the
    // grader. It is saved, so say so.
    const landed = stored && (!input.submit || stored.submitted_at)
      && sameFields(stored.scores, row.scores) && sameFields(stored.note_fields, row.note_fields)
    if (!landed) throw stale('This review changed on another device. What you wrote is still here.')
    data = stored
  }
  if (!data) throw new Error('review save returned nothing')

  return {
    id: data.id,
    application_id: data.application_id,
    reviewer_id: data.reviewer_id,
    stage: data.stage,
    scores: data.scores || {},
    note_fields: data.note_fields || {},
    submitted_at: data.submitted_at,
    updated_at: data.updated_at,
  }
}
