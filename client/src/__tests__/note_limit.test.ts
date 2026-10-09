import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NOTE_MAX_LENGTH, NOTE_WARN_REMAINING } from '../types/index.ts'

// tsx compiles .tsx here with the classic JSX transform (React.createElement),
// not the app's react-jsx, so the component needs a global React before it is
// loaded — hence the dynamic import after this line.
;(globalThis as unknown as { React: typeof React }).React = React
const { NoteCounter, NoteFieldsCard, saveStatusText } = await import(
  '../components/grading/GradingPane.tsx'
)
const { createElement } = React

function counter(length: number): string {
  return renderToStaticMarkup(createElement(NoteCounter, { length }))
}

function notesCard(text: string): string {
  return renderToStaticMarkup(
    createElement(NoteFieldsCard, {
      fields: [{ id: 'notes', label: 'Notes' }],
      values: { notes: text },
      onChange: () => {},
      onBlur: () => {},
    } as never),
  )
}

describe('Note length limit', () => {
  it('is 20,000 characters', () => {
    assert.equal(NOTE_MAX_LENGTH, 20000)
  })

  it('warns on a flat remainder, not a fraction of the cap', () => {
    assert.equal(NOTE_WARN_REMAINING, 500)
    // The old rule was 90% of the cap. At 20,000 that would start warning at
    // 18,000, roughly 300 words early.
    assert.ok(
      NOTE_MAX_LENGTH - NOTE_WARN_REMAINING > NOTE_MAX_LENGTH * 0.9,
      'the amber stretch is shorter than the old 10% one',
    )
  })
})

describe('Note counter', () => {
  it('is quiet with room to spare', () => {
    const html = counter(NOTE_MAX_LENGTH - NOTE_WARN_REMAINING - 1)
    assert.match(html, /text-slate-400/)
    assert.doesNotMatch(html, /text-warning-fg|text-danger-fg/)
  })

  it('goes amber inside the last 500 characters', () => {
    const html = counter(NOTE_MAX_LENGTH - NOTE_WARN_REMAINING + 1)
    assert.match(html, /text-warning-fg/)
  })

  it('stays quiet at 18,000, where the old 90% rule would have warned', () => {
    assert.match(counter(18000), /text-slate-400/)
  })

  it('goes red over the limit', () => {
    const html = counter(NOTE_MAX_LENGTH + 1)
    assert.match(html, /text-danger-fg/)
  })

  it('prints the count against the cap', () => {
    assert.match(counter(1240), /1,240 \/ 20,000/)
  })
})

describe('Over-limit save message', () => {
  const tooLong = saveStatusText({ status: 'idle', tooLong: true } as never)

  it('names the limit and says what to do', () => {
    assert.match(tooLong, /Notes are over 20,000 characters\. Shorten them to save\./)
  })

  it('uses no em dash', () => {
    assert.doesNotMatch(tooLong, /—/)
  })
})

describe('Notes box', () => {
  it('does not cap typing, so a long paste is not silently truncated', () => {
    assert.doesNotMatch(notesCard('a note'), /maxlength/i)
  })

  it('reports an over-limit note rather than preventing it', () => {
    const over = notesCard('x'.repeat(NOTE_MAX_LENGTH + 1))
    assert.match(over, /aria-invalid="true"/)
    assert.match(over, /border-danger/)
  })

  it('is valid while within the limit', () => {
    const ok = notesCard('x'.repeat(100))
    assert.doesNotMatch(ok, /aria-invalid="true"/)
    assert.doesNotMatch(ok, /border-danger/)
  })
})
