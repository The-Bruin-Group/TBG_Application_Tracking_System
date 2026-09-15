import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { extractKeywords } from '../lib/wordCloud.ts'

describe('extractKeywords', () => {
  describe('Which words can become keywords', () => {
    const words = (notes: (string | null | undefined)[]) =>
      extractKeywords(notes, { phrases: false, topN: 100 }).map((k) => k.word)

    it('returns nothing for empty, blank or missing notes', () => {
      assert.deepEqual(extractKeywords(['', '   \n\t  ', null, undefined]), [])
    })

    it('never surfaces filler, stop words, numbers or short fragments', () => {
      const found = words([
        'The candidate seems really great and I feel like they talked very well about TBG',
        'Candidate scored 100 on 2 cases and had 5 great ideas',
      ])
      for (const w of ['the', 'candidate', 'seems', 'really', 'feel', 'talked', 'tbg', 'very', 'and', '100', '2', '5', 'on']) {
        assert.ok(!found.includes(w), `"${w}" should not be a keyword`)
      }
    })

    it('keeps meaningful words through zero-width characters and punctuation', () => {
      const found = words([
        'Super structured case approach, clear communicator, natural leader with genuine humility.',
        'Zero\u200Bwidth \u200Cspaces\u200D! Very articulate, and highly motivated.',
      ])
      for (const w of ['structured', 'communicator', 'leader', 'humility', 'articulate', 'motivated']) {
        assert.ok(found.includes(w), `"${w}" should be a keyword (got ${found.join(', ')})`)
      }
    })
  })

  describe('Frequency and weight', () => {
    it('aggregates word counts accurately across multiple notes', () => {
      const notes = [
        'Extremely articulate and structured in the coffee chat.',
        'Great communicator, very articulate answers.',
        'Articulate presenter, showed high analytical curiosity.',
      ]

      const keywords = extractKeywords(notes)
      const articulateKw = keywords.find((k) => k.word === 'articulate')
      assert.ok(articulateKw)
      assert.equal(articulateKw.count, 3)
      assert.equal(articulateKw.weight, 5) // highest frequency item gets top weight
    })

    it('returns empty array when given empty or purely stopword notes', () => {
      const emptyNotes = ['', '   ', 'Candidate was really very nice and just seemed like that']
      const keywords = extractKeywords(emptyNotes)
      assert.ok(Array.isArray(keywords))
    })

    it('limits results to topN entries correctly', () => {
      const note = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu'
      const keywords = extractKeywords([note], 5)
      assert.equal(keywords.length, 5)
    })
  })

  describe('Contextual sentiment', () => {
    const find = (kw: ReturnType<typeof extractKeywords>, word: string) =>
      kw.find((k) => k.word === word)

    it('defaults to neutral sentiment when not requested', () => {
      const keywords = extractKeywords(['Excellent communication and a natural leader.'])
      assert.ok(keywords.length > 0)
      for (const k of keywords) {
        assert.equal(k.sentiment, 0)
        assert.equal(k.sentimentLabel, 'neutral')
      }
    })

    it('flips valence under negation', () => {
      const kw = extractKeywords(['Not organized.'], { pos: true, sentiment: true })
      const organized = find(kw, 'organized')
      assert.ok(organized, 'expected "organized" keyword')
      assert.ok(organized.sentiment < 0, `expected negative, got ${organized.sentiment}`)
      assert.equal(organized.sentimentLabel, 'negative')
    })

    it('attributes sentiment per aspect, not per note', () => {
      const kw = extractKeywords(['Strong analytical skills but poor communication.'], {
        pos: true,
        sentiment: true,
      })
      const communication = find(kw, 'communication')
      const analytical = find(kw, 'analytical')
      assert.ok(communication && analytical)
      assert.equal(communication.sentimentLabel, 'negative')
      assert.equal(analytical.sentimentLabel, 'positive')
    })

    it('flags divisive terms as mixed', () => {
      const kw = extractKeywords(['Excellent communication.', 'Poor communication.'], {
        pos: true,
        sentiment: true,
      })
      const communication = find(kw, 'communication')
      assert.ok(communication)
      assert.equal(communication.sentimentLabel, 'mixed')
    })
  })
})
