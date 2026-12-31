import { apiGet, apiPut } from '../lib/api'
import type { Application, Review, Role, Stage } from '../types'

/**
 * The grading screen's reads and the review save, all through the Worker.
 */

/**
 * The caller's grading queue for one round. The Worker decides who is in it
 * (assignments for a member, the round or the draw for an admin, one group when
 * chosen), hides names while the round is blind, and picks the one resume the
 * caller may see. The reviewer is always the signed-in user; `reviewerId` and
 * `role` are kept so the call sites stay unchanged.
 */
export async function listGradingQueue(
  cycleId: string,
  stage: Stage,
  _reviewerId: string,
  _role: Role,
  groupId?: string | null,
): Promise<Application[]> {
  const params = new URLSearchParams({ cycle_id: cycleId, stage })
  if (groupId) params.set('group_id', groupId)
  return apiGet<Application[]>(`/api/reviews/queue?${params}`)
}

/** The caller's own reviews, optionally for one round. */
export async function listReviewsForReviewer(_reviewerId: string, stage?: Stage): Promise<Review[]> {
  return apiGet<Review[]>(`/api/reviews/mine${stage ? `?stage=${stage}` : ''}`)
}

/**
 * Saves or updates a reviewer's scores and interview notes.
 *
 * Migrated behind the service (Slice 4). The server upserts under RLS impersonation
 * and — the key change — sources reviewer_id from the authenticated token
 * (auth.uid()), NOT from the payload. `reviewerId` is kept in the signature for
 * call-site compatibility but is ignored server-side. Signature unchanged, so the
 * call site (GradingScreen.tsx) is untouched.
 */
export async function saveReview(input: {
  applicationId: string
  reviewerId: string
  stage: Stage
  scores: Record<string, number | null>
  noteFields: Record<string, string>
  submit: boolean
  /** The review's updated_at as this edit started from it, or null if there was none. */
  seen_updated_at: string | null
}): Promise<Review> {
  return apiPut<Review>('/api/reviews', input)
}
