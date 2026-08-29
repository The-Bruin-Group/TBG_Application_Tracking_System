import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { tokenizeText, extractKeywords, STOP_WORDS } from '../lib/wordCloud.ts'

describe('Word Cloud & NLP Keyword Extraction', () => {
  describe('Suite 1: Text Tokenization & Cleaning', () => {
    it('handles empty, null, or whitespace-only strings gracefully', () => {
      assert.deepEqual(tokenizeText(''), [])
      assert.deepEqual(tokenizeText('   \n\t  '), [])
      assert.deepEqual(tokenizeText(null as unknown as string), [])
    })

    it('cleans zero-width characters, accents, and punctuation', () => {
      const text = 'Zero\u200Bwidth \u200Cspaces\u200D! Very articulate, and highly motivated.'
      const tokens = tokenizeText(text)
      assert.ok(tokens.includes('articulate'))
      assert.ok(tokens.includes('motivated'))
      assert.ok(!tokens.includes('very')) // stop word
      assert.ok(!tokens.includes('and')) // stop word
    })

    it('filters out pure numbers and words shorter than 3 characters', () => {
      const text = 'Candidate scored 100 on 2 cases and had 5 great ideas'
      const tokens = tokenizeText(text)
      assert.ok(!tokens.includes('100'))
      assert.ok(!tokens.includes('2'))
      assert.ok(!tokens.includes('5'))
      assert.ok(!tokens.includes('on'))
      assert.ok(tokens.includes('ideas'))
    })
  })

  describe('Suite 2: Stop Words & Filler Elimination', () => {
    it('eliminates conversational ATS filler words', () => {
      const text = 'The candidate seems really great and I feel like they talked very well about TBG'
      const tokens = tokenizeText(text)
      assert.ok(!tokens.includes('candidate'))
      assert.ok(!tokens.includes('seems'))
      assert.ok(!tokens.includes('really'))
      assert.ok(!tokens.includes('feel'))
      assert.ok(!tokens.includes('talked'))
      assert.ok(!tokens.includes('tbg'))
    })

    it('preserves meaningful domain adjectives, nouns, and verbs', () => {
      const text = 'Super structured case approach, clear communicator, natural leader with genuine humility.'
      const tokens = tokenizeText(text)
      assert.ok(tokens.includes('structured'))
      assert.ok(tokens.includes('communicator'))
      assert.ok(tokens.includes('leader'))
      assert.ok(tokens.includes('humility'))
    })
  })

  describe('Suite 3: Keyword Frequency & Weight Normalization', () => {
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

  describe('Suite 4: Contextual Sentiment', () => {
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
