import { ROUND_CONFIG, type Review, type Stage } from '../types'

/**
 * One member's note as the Deliberation page shows it: the words only.
 *
 * Deliberation lists what members wrote without who wrote it or how they
 * scored — the scores already appear as the consensus figures above the list,
 * and names pull the room toward the person rather than the point. So this
 * shape deliberately has no reviewer, score, or timestamp fields: anything the
 * list can render has to come through here, and there is nothing here that
 * identifies anyone.
 */
export interface DeliberationNote {
  id: string
  stage: Stage
  text: string
}

/**
 * Picks and orders the notes the Deliberation page shows for a round.
 *
 * - **Submitted only.** A draft isn't a member's settled view, and a Draft
 *   badge would single out the one person who hasn't submitted yet.
 * - **Non-empty only.** A review can carry scores and no written note; with
 *   scores off this list it would render as an empty card.
 * - **Every note field, configured ones first.** The word cloud indexes every
 *   value in `note_fields`, so the list must show all of them too — otherwise
 *   clicking a word could filter to a note that doesn't visibly contain it.
 * - **Ordered by review id.** Reviews arrive newest-submitted first, and that
 *   order hints at who wrote what. Ids are random UUIDs: stable between visits,
 *   and they carry nothing about the writer or the time.
 */
export function deliberationNotes(reviews: Review[]): DeliberationNote[] {
  return reviews
    .filter((review) => review.submitted_at)
    .map((review) => ({ id: review.id, stage: review.stage, text: noteText(review) }))
    .filter((note) => note.text !== '')
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/** Keep the notes that mention any of a keyword's surface forms, case-insensitively. */
export function notesMatching(notes: DeliberationNote[], surfaceForms: string[]): DeliberationNote[] {
  const forms = surfaceForms.map((form) => form.toLowerCase())
  return notes.filter((note) => {
    const lower = note.text.toLowerCase()
    return forms.some((form) => lower.includes(form))
  })
}

/**
 * A review's note fields as one block of text. Every round has a single
 * `notes` field now, so there's no per-field label to keep; notes merged from
 * the old three-box form already carry their old headings inline.
 */
function noteText(review: Review): string {
  const configured = (ROUND_CONFIG[review.stage]?.noteFields ?? []).map((field) => field.id)
  const extra = Object.keys(review.note_fields ?? {}).filter((key) => !configured.includes(key))
  return [...configured, ...extra]
    .map((key) => review.note_fields?.[key]?.trim() ?? '')
    .filter((text) => text !== '')
    .join('\n\n')
}
