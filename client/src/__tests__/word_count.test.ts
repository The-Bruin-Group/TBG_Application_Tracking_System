import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { countWords } from '../lib/wordCount.ts'

// What survived of applicant_portal_v2 (#127). Its form-step, storage-path,
// decision-state and permission sections tested copies written inside the
// test; the Worker suites (applications, documents) cover those for real.

describe('countWords', () => {
  it('counts plain words and ignores whitespace', () => {
    assert.equal(countWords(''), 0)
    assert.equal(countWords('   \n\t  '), 0)
    assert.equal(countWords('The Bruin Group'), 3)
  })

  it('counts hyphenated and apostrophised words once', () => {
    assert.equal(countWords('Client-focused management consulting at UCLA.'), 5)
    assert.equal(countWords("I'm a student’s friend"), 4)
  })

  it('strips zero-width characters that slip in from Google Docs', () => {
    assert.equal(countWords('Zero​width‌spaces‍test﻿done'), 1)
    assert.equal(countWords('Zero ​width ‌spaces ‍test ﻿done'), 5)
  })

  it('does not count stray punctuation as words', () => {
    assert.equal(countWords('— , . !'), 0)
  })

  it('reaches a 250-word limit at exactly 250 words', () => {
    const answer = Array.from({ length: 250 }, (_, i) => `word${i}`).join(' ')
    assert.equal(countWords(answer), 250)
    assert.equal(countWords(answer + ' one-more'), 251)
  })
})
