import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { deliberationNotes, notesMatching } from '../lib/deliberationNotes.ts'
import type { Review, Stage } from '../types/index.ts'

function review(id: string, overrides: Partial<Review> = {}): Review {
  return {
    id,
    application_id: 'app-1',
    reviewer_id: `reviewer-${id}`,
    stage: 'coffee_chat' as Stage,
    scores: { communication: 4 },
    note_fields: { notes: `note ${id}` },
    submitted_at: '2026-09-10T12:00:00.000Z',
    ...overrides,
  } as Review
}

describe('deliberationNotes', () => {
  it('leaves out drafts', () => {
    const notes = deliberationNotes([review('a'), review('b', { submitted_at: null })])
    assert.deepEqual(notes.map((n) => n.id), ['a'])
  })

  it('leaves out reviews with no written note', () => {
    const notes = deliberationNotes([
      review('a'),
      review('b', { note_fields: {} }),
      review('c', { note_fields: { notes: '   \n ' } }),
    ])
    assert.deepEqual(notes.map((n) => n.id), ['a'])
  })

  it('carries nothing that identifies the writer or their scores', () => {
    const [note] = deliberationNotes([review('a')])
    assert.deepEqual(Object.keys(note).sort(), ['id', 'stage', 'text'])
  })

  it('orders by id, not by when a note was submitted', () => {
    const notes = deliberationNotes([
      review('c', { submitted_at: '2026-09-01T00:00:00.000Z' }),
      review('a', { submitted_at: '2026-09-03T00:00:00.000Z' }),
      review('b', { submitted_at: '2026-09-02T00:00:00.000Z' }),
    ])
    assert.deepEqual(notes.map((n) => n.id), ['a', 'b', 'c'])
  })

  it('keeps each note on its own stage, so showcase and final round can be split', () => {
    const notes = deliberationNotes([
      review('a', { stage: 'group_showcase' }),
      review('b', { stage: 'final_round' }),
    ])
    assert.deepEqual(
      notes.map((n) => [n.id, n.stage]),
      [['a', 'group_showcase'], ['b', 'final_round']],
    )
  })

  it('shows every note field the word cloud indexes, configured field first', () => {
    const [note] = deliberationNotes([
      review('a', { note_fields: { legacy_key: 'older text', notes: 'current text' } }),
    ])
    assert.equal(note.text, 'current text\n\nolder text')
  })
})

describe('notesMatching', () => {
  it('matches any surface form, ignoring case', () => {
    const notes = deliberationNotes([
      review('a', { note_fields: { notes: 'Strong Leadership in the case' } }),
      review('b', { note_fields: { notes: 'quiet but thoughtful' } }),
      review('c', { note_fields: { notes: 'led the group well' } }),
    ])
    assert.deepEqual(
      notesMatching(notes, ['leadership', 'led']).map((n) => n.id),
      ['a', 'c'],
    )
  })
})
