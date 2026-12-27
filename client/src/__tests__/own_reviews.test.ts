import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { ownReviews } from '../lib/ownReviews'
import type { Review, Stage } from '../types'

const review = (stage: Stage, over: Partial<Review> = {}): Review => ({
  id: `${stage}-${over.reviewer_id ?? 'me'}`,
  application_id: 'app',
  reviewer_id: 'me',
  stage,
  scores: { overall: 4 },
  note_fields: { notes: 'Good listener' },
  submitted_at: null,
  ...over,
})

describe("a reviewer's own notes in the applicant drawer", () => {
  it('keeps every round, latest first', () => {
    const rows = [review('coffee_chat'), review('final_round'), review('group_showcase')]
    assert.deepEqual(ownReviews(rows, 'me').map((r) => r.stage), ['final_round', 'group_showcase', 'coffee_chat'])
  })

  // An admin's read returns everyone's reviews, so this filter is what keeps
  // colleagues' notes out of "Your notes".
  it("leaves out colleagues' reviews, and everything when signed out", () => {
    const rows = [review('coffee_chat'), review('coffee_chat', { reviewer_id: 'them' })]
    assert.deepEqual(ownReviews(rows, 'me').map((r) => r.reviewer_id), ['me'])
    assert.deepEqual(ownReviews(rows, undefined), [])
  })

  it('leaves out an empty draft but keeps one with only a score or only a note', () => {
    const rows = [
      review('coffee_chat', { scores: { overall: null }, note_fields: { notes: ' ' } }),
      review('group_showcase', { note_fields: {} }),
      review('final_round', { scores: {} }),
    ]
    assert.deepEqual(ownReviews(rows, 'me').map((r) => r.stage), ['final_round', 'group_showcase'])
  })
})
