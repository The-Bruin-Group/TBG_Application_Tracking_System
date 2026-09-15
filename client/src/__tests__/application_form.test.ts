import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { countWords } from '../lib/applicationForm.ts'

describe('countWords', () => {
  it('counts nothing in empty or whitespace-only text', () => {
    assert.equal(countWords(''), 0)
    assert.equal(countWords('   \n\t  \r\n '), 0)
  })

  it('keeps contractions, hyphenations and decimals whole', () => {
    assert.equal(countWords("Don't worry, it's state-of-the-art and user-friendly."), 6)
    assert.equal(countWords('GPA: 3.95 with 100% attendance in 2026'), 7)
  })

  it('counts accented letters as letters', () => {
    assert.equal(countWords('Café résumé naïve über façade'), 5)
  })

  it('strips zero-width characters pasted in from Docs or Word', () => {
    assert.equal(countWords('Zero ​width ‌spaces ‍test ﻿done'), 5)
    // With no real space around them they join the text into one word.
    assert.equal(countWords('Zero​width‌spaces‍test﻿done'), 1)
    assert.equal(countWords('c​afé'), 1)
  })

  it('counts no words in punctuation or emoji', () => {
    assert.equal(countWords('--- ••• *** ——— !!! ???'), 0)
    assert.equal(countWords('🚀 🔥 👨‍💻 🌟'), 0)
    assert.equal(countWords('Great applicant! 🚀 Very excited to join TBG.'), 7)
  })

  it('splits on an em dash with no spaces', () => {
    assert.equal(countWords('Word1—Word2'), 2)
  })

  it('is exact at a word limit', () => {
    const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i + 1}`).join(' ')
    assert.equal(countWords(words(250)), 250)
    assert.equal(countWords(words(251)), 251)
  })
})
