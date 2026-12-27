import { STAGE_ORDER, type Review } from '../types'

/**
 * One reviewer's own reviews of a candidate, latest round first, leaving out
 * any with nothing in them. Every round, not just the candidate's current one:
 * advancing someone must not hide what was written about them.
 */
export function ownReviews(reviews: Review[], userId: string | undefined): Review[] {
  return reviews
    .filter(
      (r) =>
        r.reviewer_id === userId &&
        (Object.values(r.scores).some((s) => s !== null) || Object.values(r.note_fields).some((n) => n.trim())),
    )
    .sort((a, b) => STAGE_ORDER.indexOf(b.stage) - STAGE_ORDER.indexOf(a.stage))
}
