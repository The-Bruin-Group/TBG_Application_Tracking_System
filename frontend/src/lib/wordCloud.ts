/**
 * Natural language tokenization and keyword extraction utility
 * for member review notes in Deliberation.
 *
 * Pipeline: sentence split -> tokenize -> stopword removal (or POS filtering)
 * -> Porter stemming -> n-gram (uni/bi/tri) generation -> TF-IDF scoring against
 * a candidate corpus -> normalized visual weights.
 *
 * The default extractor is dependency-free (stopword-based). Passing `pos: true`
 * uses `compromise` to keep only nouns/adjectives and build phrases from
 * grammatical noun-phrase runs, yielding cleaner descriptors.
 */
import nlp from 'compromise'

/**
 * Domain lexicon: evaluation "-ed" descriptors that `compromise` tends to
 * mistag as past-tense verbs (e.g. "structured thinker"). In review-note
 * context these are overwhelmingly adjectival, so we force the Adjective tag
 * to keep them as descriptors and let them head noun phrases.
 */
nlp.plugin({
  words: {
    structured: 'Adjective', motivated: 'Adjective', driven: 'Adjective',
    organized: 'Adjective', disciplined: 'Adjective', dedicated: 'Adjective',
    polished: 'Adjective', reserved: 'Adjective', focused: 'Adjective',
    composed: 'Adjective', grounded: 'Adjective', accomplished: 'Adjective',
    detailed: 'Adjective', seasoned: 'Adjective', collected: 'Adjective',
    experienced: 'Adjective', refined: 'Adjective', rounded: 'Adjective',
    talented: 'Adjective', personable: 'Adjective',
  },
})

export interface WordFrequency {
  /** Display form — the most common original spelling that maps to this term. */
  word: string
  /** Stable identity for the term (space-joined stems). Used for selection/filtering. */
  key: string
  /** Raw number of occurrences in the target document. */
  count: number
  /** TF-IDF score (higher = more distinctive/important). */
  score: number
  /** Normalized visual weight scale 1 (lowest) to 5 (highest). */
  weight: number
  /** Number of tokens in the term (1 = word, 2 = bigram, 3 = trigram). */
  n: number
  /** All original spellings observed for this term, for substring filtering of notes. */
  surfaceForms: string[]
  /**
   * Mean contextual sentiment across occurrences, in [-1, 1]. 0 when sentiment
   * scoring was not requested or the term had no sentiment-bearing context.
   */
  sentiment: number
  /**
   * Categorical tone derived from mean + spread: 'mixed' marks divisive terms
   * (praised by some reviewers, criticized by others). 'neutral' by default.
   */
  sentimentLabel: SentimentLabel
}

export type SentimentLabel = 'positive' | 'negative' | 'neutral' | 'mixed'

export interface KeywordOptions {
  /** Maximum number of keywords to return. */
  topN?: number
  /**
   * Background documents used only for IDF (document frequency). Each entry is
   * one other candidate's collection of note texts. When omitted or small, IDF
   * degrades gracefully toward smoothed term frequency.
   */
  corpus?: (string | null | undefined)[][]
  /** Include bigrams/trigrams as phrase candidates. Defaults to true. */
  phrases?: boolean
  /**
   * Use POS-driven extraction (via compromise): keep only nouns/adjectives and
   * build phrases from grammatical noun-phrase runs. Defaults to false
   * (dependency-free stopword-based extraction).
   */
  pos?: boolean
  /**
   * Compute per-term contextual sentiment (mean + divisiveness) from the target
   * document's clauses. Defaults to false. Corpus documents are never scored.
   */
  sentiment?: boolean
}

/**
 * Common English stop words + ATS contextual filler words to exclude
 * so the word cloud surfaces high-signal descriptors.
 */
export const STOP_WORDS = new Set([
  // General English stop words
  'a', 'about', 'above', 'after', 'again', 'against', 'all', 'am', 'an', 'and',
  'any', 'are', 'aren', 'arent', 'as', 'at', 'be', 'because', 'been', 'before',
  'being', 'below', 'between', 'both', 'but', 'by', 'can', 'cant', 'cannot',
  'could', 'couldnt', 'did', 'didnt', 'do', 'does', 'doesnt', 'doing', 'dont',
  'down', 'during', 'each', 'few', 'for', 'from', 'further', 'had', 'hadnt',
  'has', 'hasnt', 'have', 'havent', 'having', 'he', 'hed', 'hell', 'hes',
  'her', 'here', 'heres', 'hers', 'herself', 'him', 'himself', 'his', 'how',
  'hows', 'i', 'id', 'ill', 'im', 'ive', 'if', 'in', 'into', 'is', 'isnt',
  'it', 'its', 'itself', 'lets', 'me', 'more', 'most', 'mustnt', 'my',
  'myself', 'no', 'nor', 'not', 'of', 'off', 'on', 'once', 'only', 'or',
  'other', 'ought', 'our', 'ours', 'ourselves', 'out', 'over', 'own', 'same',
  'shant', 'she', 'shed', 'shell', 'shes', 'should', 'shouldnt', 'so', 'some',
  'such', 'than', 'that', 'thats', 'the', 'their', 'theirs', 'them',
  'themselves', 'then', 'there', 'theres', 'these', 'they', 'theyd', 'theyll',
  'theyre', 'theyve', 'this', 'those', 'through', 'to', 'too', 'under',
  'until', 'up', 'very', 'was', 'wasnt', 'we', 'wed', 'well', 'were', 'werent',
  'weve', 'what', 'whats', 'when', 'whens', 'where', 'wheres', 'which',
  'while', 'who', 'whos', 'whom', 'why', 'whys', 'with', 'wont', 'would',
  'wouldnt', 'you', 'youd', 'youll', 'youre', 'youve', 'your', 'yours',
  'yourself', 'yourselves',

  // Common ATS/Evaluation conversational fillers
  'candidate', 'applicant', 'person', 'someone', 'seem', 'seems', 'seemed',
  'seeming', 'feel', 'feels', 'felt', 'feeling', 'really', 'quite', 'just',
  'think', 'thinks', 'thought', 'thinking', 'said', 'say', 'says', 'saying',
  'also', 'bit', 'much', 'like', 'likes', 'liked', 'lot', 'lots', 'overall',
  'round', 'get', 'gets', 'got', 'getting', 'want', 'wants', 'wanted',
  'make', 'makes', 'made', 'making', 'see', 'sees', 'seen', 'saw', 'seeing',
  'come', 'comes', 'came', 'coming', 'go', 'goes', 'went', 'going',
  'take', 'takes', 'took', 'taking', 'know', 'knows', 'knew', 'knowing',
  'talk', 'talked', 'talking', 'talks', 'spoke', 'speak', 'speaks',
  'thing', 'things', 'way', 'ways', 'gave', 'give', 'gives', 'giving',
  'asked', 'ask', 'asks', 'asking', 'tbg', 'bruin', 'group', 'ucla',
])

/** True when a raw token carries signal (not a stopword, number, or fragment). */
function isContentToken(w: string): boolean {
  return w.length >= 3 && !STOP_WORDS.has(w) && !/^\d+$/.test(w)
}

/**
 * Strips zero-width characters, punctuation, and splits into clean lowercase tokens.
 * Returns surface (un-stemmed) content tokens.
 */
export function tokenizeText(text: string): string[] {
  if (!text) return []

  // Remove zero-width characters and normalize
  const cleaned = text
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .normalize('NFKD')

  // Replace punctuation/hyphens/quotes with whitespace while preserving letters & numbers
  return cleaned
    .replace(/['’]/g, '') // strip apostrophes inside contractions (e.g. don't -> dont)
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter(isContentToken)
}

/**
 * Porter stemmer (Martin Porter, 1980). Collapses inflections so
 * "communicate/communicated/communication" share one stem key.
 */
export function stem(w: string): string {
  const step2list: Record<string, string> = {
    ational: 'ate', tional: 'tion', enci: 'ence', anci: 'ance', izer: 'ize',
    bli: 'ble', alli: 'al', entli: 'ent', eli: 'e', ousli: 'ous',
    ization: 'ize', ation: 'ate', ator: 'ate', alism: 'al', iveness: 'ive',
    fulness: 'ful', ousness: 'ous', aliti: 'al', iviti: 'ive', biliti: 'ble',
    logi: 'log',
  }
  const step3list: Record<string, string> = {
    icate: 'ic', ative: '', alize: 'al', iciti: 'ic', ical: 'ic', ful: '', ness: '',
  }

  const c = '[^aeiou]'
  const v = '[aeiouy]'
  const CC = c + '[^aeiouy]*'
  const VV = v + '[aeiou]*'
  const mgr0 = '^(' + CC + ')?' + VV + CC
  const meq1 = '^(' + CC + ')?' + VV + CC + '(' + VV + ')?$'
  const mgr1 = '^(' + CC + ')?' + VV + CC + VV + CC
  const sV = '^(' + CC + ')?' + v

  if (w.length < 3) return w

  let word = w
  let re: RegExp
  let re2: RegExp
  let re3: RegExp
  let re4: RegExp
  let stemPart: string
  let suffix: string

  const firstch = word[0]
  if (firstch === 'y') word = 'Y' + word.substring(1)

  // Step 1a
  re = /^(.+?)(ss|i)es$/
  re2 = /^(.+?)([^s])s$/
  if (re.test(word)) word = word.replace(re, '$1$2')
  else if (re2.test(word)) word = word.replace(re2, '$1$2')

  // Step 1b
  re = /^(.+?)eed$/
  re2 = /^(.+?)(ed|ing)$/
  if (re.test(word)) {
    const fp = re.exec(word)!
    re = new RegExp(mgr0)
    if (re.test(fp[1])) {
      re = /.$/
      word = word.replace(re, '')
    }
  } else if (re2.test(word)) {
    const fp = re2.exec(word)!
    stemPart = fp[1]
    re2 = new RegExp(sV)
    if (re2.test(stemPart)) {
      word = stemPart
      re2 = /(at|bl|iz)$/
      re3 = /([^aeiouylsz])\1$/
      re4 = new RegExp('^' + CC + v + '[^aeiouwxy]$')
      if (re2.test(word)) word = word + 'e'
      else if (re3.test(word)) {
        re = /.$/
        word = word.replace(re, '')
      } else if (re4.test(word)) word = word + 'e'
    }
  }

  // Step 1c
  re = /^(.+?)y$/
  if (re.test(word)) {
    const fp = re.exec(word)!
    stemPart = fp[1]
    re = new RegExp(sV)
    if (re.test(stemPart)) word = stemPart + 'i'
  }

  // Step 2
  re = /^(.+?)(ational|tional|enci|anci|izer|bli|alli|entli|eli|ousli|ization|ation|ator|alism|iveness|fulness|ousness|aliti|iviti|biliti|logi)$/
  if (re.test(word)) {
    const fp = re.exec(word)!
    stemPart = fp[1]
    suffix = fp[2]
    re = new RegExp(mgr0)
    if (re.test(stemPart)) word = stemPart + step2list[suffix]
  }

  // Step 3
  re = /^(.+?)(icate|ative|alize|iciti|ical|ful|ness)$/
  if (re.test(word)) {
    const fp = re.exec(word)!
    stemPart = fp[1]
    suffix = fp[2]
    re = new RegExp(mgr0)
    if (re.test(stemPart)) word = stemPart + step3list[suffix]
  }

  // Step 4
  re = /^(.+?)(al|ance|ence|er|ic|able|ible|ant|ement|ment|ent|ou|ism|ate|iti|ous|ive|ize)$/
  re2 = /^(.+?)(s|t)(ion)$/
  if (re.test(word)) {
    const fp = re.exec(word)!
    stemPart = fp[1]
    re = new RegExp(mgr1)
    if (re.test(stemPart)) word = stemPart
  } else if (re2.test(word)) {
    const fp = re2.exec(word)!
    stemPart = fp[1] + fp[2]
    re2 = new RegExp(mgr1)
    if (re2.test(stemPart)) word = stemPart
  }

  // Step 5
  re = /^(.+?)e$/
  if (re.test(word)) {
    const fp = re.exec(word)!
    stemPart = fp[1]
    re = new RegExp(mgr1)
    re2 = new RegExp(meq1)
    re3 = new RegExp('^' + CC + v + '[^aeiouwxy]$')
    if (re.test(stemPart) || (re2.test(stemPart) && !re3.test(stemPart))) word = stemPart
  }
  re = /ll$/
  re2 = new RegExp(mgr1)
  if (re.test(word) && re2.test(word)) {
    re = /.$/
    word = word.replace(re, '')
  }

  if (firstch === 'y') word = 'y' + word.substring(1)
  return word
}

interface Token {
  raw: string
  stem: string
}

/**
 * Splits text into "runs" of consecutive content tokens. Sentence boundaries
 * and stopwords break runs so n-grams never bridge across them
 * (e.g. "strong and clear" yields no "strong clear" bigram).
 */
function contentRuns(text: string): Token[][] {
  const cleaned = text.replace(/[\u200B-\u200D\uFEFF]/g, '').normalize('NFKD')
  const runs: Token[][] = []

  for (const sentence of cleaned.split(/[.!?;\n\r]+/)) {
    const words = sentence
      .replace(/['’]/g, '')
      .replace(/[^a-zA-Z0-9\s]/g, ' ')
      .toLowerCase()
      .split(/\s+/)

    let run: Token[] = []
    for (const w of words) {
      if (isContentToken(w)) {
        run.push({ raw: w, stem: stem(w) })
      } else if (run.length) {
        runs.push(run)
        run = []
      }
    }
    if (run.length) runs.push(run)
  }

  return runs
}

/**
 * POS-driven variant of {@link contentRuns}: keeps only noun/adjective terms
 * and breaks runs on any other part of speech (verbs, adverbs, determiners,
 * conjunctions) and sentence boundaries. N-grams formed from these runs are
 * grammatical noun phrases ("strong communicator", "culture fit") rather than
 * raw adjacency, which also removes the redundant-overlap clutter of the
 * stopword-based extractor.
 */
function posRuns(text: string): Token[][] {
  const runs: Token[][] = []
  let run: Token[] = []
  const flush = () => {
    if (run.length) {
      runs.push(run)
      run = []
    }
  }

  for (const sentence of nlp(text).json() as { terms?: { text?: string; tags?: string[] }[] }[]) {
    for (const term of sentence.terms ?? []) {
      const tags = term.tags ?? []
      const raw = (term.text ?? '')
        .replace(/['’]/g, '')
        .replace(/[^a-zA-Z0-9]/g, '')
        .toLowerCase()
      const isDescriptor = tags.includes('Noun') || tags.includes('Adjective')
      // Stopword check still applies (drops "candidate", "group", filler nouns).
      if (isDescriptor && isContentToken(raw)) {
        run.push({ raw, stem: stem(raw) })
      } else {
        flush()
      }
    }
    flush() // sentence boundary
  }
  flush()

  return runs
}

interface TermAgg {
  count: number
  /** surface spelling -> occurrences, to pick a display form. */
  surfaces: Map<string, number>
  n: number
}

/** Aggregates uni/bi/tri-gram term counts for one document (a candidate's notes). */
function documentTerms(
  texts: (string | null | undefined)[],
  maxN: number,
  usePos: boolean,
): Map<string, TermAgg> {
  const terms = new Map<string, TermAgg>()
  const runsOf = usePos ? posRuns : contentRuns

  for (const text of texts) {
    if (!text) continue
    for (const run of runsOf(text)) {
      for (let n = 1; n <= maxN; n++) {
        for (let i = 0; i + n <= run.length; i++) {
          const gram = run.slice(i, i + n)
          const key = gram.map((g) => g.stem).join(' ')
          const surface = gram.map((g) => g.raw).join(' ')
          let agg = terms.get(key)
          if (!agg) {
            agg = { count: 0, surfaces: new Map(), n }
            terms.set(key, agg)
          }
          agg.count += 1
          agg.surfaces.set(surface, (agg.surfaces.get(surface) ?? 0) + 1)
        }
      }
    }
  }

  return terms
}

/** Multi-word terms are rarer than single words; nudge them so phrases surface. */
function phraseBoost(n: number): number {
  if (n === 2) return 1.5
  if (n >= 3) return 1.8
  return 1
}

/* ------------------------------------------------------------------------- *
 * Contextual sentiment
 *
 * A curated, domain-tuned lexicon (valence -2..+2) rather than a generic one:
 * interview-note vocabulary is context-flipped ("crushed it" is positive,
 * "aggressive"/"quiet" lean negative) so a general lexicon mis-scores it. Easily
 * extended one line at a time as gaps surface — same story as POS_ADJECTIVES.
 * ------------------------------------------------------------------------- */
const SENTIMENT_LEXICON: Record<string, number> = {
  // Positive — strong
  excellent: 2, outstanding: 2, exceptional: 2, impressive: 2, impressed: 2,
  brilliant: 2, superb: 2, fantastic: 2, amazing: 2, stellar: 2, phenomenal: 2,
  standout: 2, excelled: 2, nailed: 2, crushed: 2, shined: 2, love: 2, loved: 2,
  best: 2, wonderful: 2,
  // Positive — mild
  good: 1, solid: 1, strong: 1, great: 1, nice: 1, clear: 1, articulate: 1,
  thoughtful: 1, insightful: 1, confident: 1, prepared: 1, organized: 1,
  structured: 1, driven: 1, motivated: 1, passionate: 1, personable: 1,
  engaging: 1, curious: 1, sharp: 1, capable: 1, competent: 1, polished: 1,
  mature: 1, genuine: 1, humble: 1, collaborative: 1, positive: 1,
  enthusiastic: 1, knowledgeable: 1, professional: 1, likeable: 1, friendly: 1,
  warm: 1, natural: 1, promising: 1, comfortable: 1, thorough: 1, creative: 1,
  logical: 1, personality: 1, standard: 0,
  // Negative — mild
  concern: -1, concerns: -1, concerning: -1, unclear: -1, confusing: -1,
  disorganized: -1, unprepared: -1, nervous: -1, hesitant: -1, shy: -1,
  quiet: -1, awkward: -1, rambling: -1, rambled: -1, generic: -1, vague: -1,
  boring: -1, average: -1, mediocre: -1, lacking: -1, lackluster: -1,
  robotic: -1, rehearsed: -1, aggressive: -1, defensive: -1, dismissive: -1,
  immature: -1, scattered: -1, unfocused: -1, superficial: -1, underwhelming: -1,
  flat: -1, weakness: -1, weaknesses: -1, difficulty: -1, struggled: -1,
  struggle: -1, worried: -1, worrying: -1, doubt: -1, doubts: -1, fumbled: -1,
  // Negative — strong
  terrible: -2, awful: -2, poor: -2, weak: -2, horrible: -2, disaster: -2,
  unprofessional: -2, arrogant: -2, rude: -2, dishonest: -2, flags: -2,
  floundered: -2, bombed: -2,
}

const INTENSIFIERS: Record<string, number> = {
  very: 1.5, extremely: 1.8, really: 1.4, incredibly: 1.8, remarkably: 1.7,
  highly: 1.5, super: 1.5, so: 1.3, truly: 1.4, absolutely: 1.6, especially: 1.4,
  exceptionally: 1.7, quite: 1.2, particularly: 1.3, genuinely: 1.3,
}

const DAMPENERS: Record<string, number> = {
  somewhat: 0.6, slightly: 0.5, fairly: 0.7, relatively: 0.7, marginally: 0.5,
  mildly: 0.6, kinda: 0.6, kind: 0.6, bit: 0.6, little: 0.6, rather: 0.8,
}

const NEGATORS = new Set([
  'not', 'no', 'never', 'none', 'cannot', 'cant', 'wont', 'without', 'lacks',
  'lacking', 'lack', 'hardly', 'barely', 'isnt', 'wasnt', 'arent', 'werent',
  'dont', 'didnt', 'doesnt', 'neither', 'nor', 'nothing', 'couldnt', 'wouldnt',
  'shouldnt',
])

/** Stemmed view of the lexicon so inflections ("concerns" -> "concern") match. */
const SENTIMENT_STEMMED: Map<string, number> = (() => {
  const m = new Map<string, number>()
  for (const [word, val] of Object.entries(SENTIMENT_LEXICON)) {
    const s = stem(word)
    if (!m.has(s)) m.set(s, val)
  }
  return m
})()

const SENTIMENT_DEADBAND = 0.12
const SENTIMENT_MIXED_SPREAD = 0.5

/** Splits text into clauses, breaking on sentence punctuation and contrast conjunctions. */
function clauses(text: string): string[] {
  return text
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .normalize('NFKD')
    .split(/[.!?;\n\r]+|\b(?:but|however|although|though|yet|whereas|while)\b/i)
    .map((c) => c.trim())
    .filter(Boolean)
}

/**
 * Scores one clause in [-1, 1]. Sums lexicon valences, applying a short lookback
 * for negation (flip) and intensifier/dampener (scale), then squashes with tanh.
 */
function scoreClause(clause: string): number {
  const words = clause
    .replace(/['’]/g, '')
    .replace(/[^a-zA-Z\s]/g, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)

  let total = 0
  for (let i = 0; i < words.length; i++) {
    const base = SENTIMENT_LEXICON[words[i]] ?? SENTIMENT_STEMMED.get(stem(words[i]))
    if (base === undefined) continue

    let mult = 1
    let negate = false
    for (let j = i - 1; j >= 0 && j >= i - 3; j--) {
      const m = words[j]
      if (NEGATORS.has(m)) {
        negate = true
        break
      } else if (INTENSIFIERS[m] !== undefined) {
        mult *= INTENSIFIERS[m]
      } else if (DAMPENERS[m] !== undefined) {
        mult *= DAMPENERS[m]
      } else {
        break // only contiguous modifiers apply
      }
    }

    let val = base * mult
    if (negate) val *= -0.8 // negation rarely fully inverts intensity
    total += val
  }

  return Math.tanh(total / 3)
}

/** Term keys present in a clause, mirroring documentTerms' key generation. */
function clauseTermKeys(clause: string, maxN: number, usePos: boolean): Set<string> {
  const runsOf = usePos ? posRuns : contentRuns
  const keys = new Set<string>()
  for (const run of runsOf(clause)) {
    for (let n = 1; n <= maxN; n++) {
      for (let i = 0; i + n <= run.length; i++) {
        keys.add(
          run
            .slice(i, i + n)
            .map((g) => g.stem)
            .join(' '),
        )
      }
    }
  }
  return keys
}

interface SentAgg {
  sum: number
  sumSq: number
  n: number
}

/** Aggregates clause-level sentiment onto each term across the target document. */
function documentSentiments(
  texts: (string | null | undefined)[],
  maxN: number,
  usePos: boolean,
): Map<string, SentAgg> {
  const acc = new Map<string, SentAgg>()
  for (const text of texts) {
    if (!text) continue
    for (const clause of clauses(text)) {
      const score = scoreClause(clause)
      for (const key of clauseTermKeys(clause, maxN, usePos)) {
        const a = acc.get(key) ?? { sum: 0, sumSq: 0, n: 0 }
        a.sum += score
        a.sumSq += score * score
        a.n += 1
        acc.set(key, a)
      }
    }
  }
  return acc
}

/** Derives a categorical tone from a term's sentiment mean and spread. */
function sentimentLabel(mean: number, spread: number, n: number): SentimentLabel {
  if (n >= 2 && spread >= SENTIMENT_MIXED_SPREAD) return 'mixed'
  if (mean > SENTIMENT_DEADBAND) return 'positive'
  if (mean < -SENTIMENT_DEADBAND) return 'negative'
  return 'neutral'
}

/**
 * Extracts top descriptive keywords with TF-IDF weights from a collection of
 * note texts (the target document). Pass `corpus` for cross-candidate IDF so
 * distinctive terms outrank pool-wide filler; omit it for plain frequency.
 *
 * Backward compatible: the second argument may be a plain `topN` number.
 */
export function extractKeywords(
  texts: (string | null | undefined)[],
  optionsOrTopN: KeywordOptions | number = {},
): WordFrequency[] {
  const opts: KeywordOptions =
    typeof optionsOrTopN === 'number' ? { topN: optionsOrTopN } : optionsOrTopN
  const topN = opts.topN ?? 25
  const maxN = opts.phrases === false ? 1 : 3
  const corpus = opts.corpus ?? []
  const usePos = opts.pos ?? false

  const target = documentTerms(texts, maxN, usePos)
  if (target.size === 0) return []

  // Contextual sentiment for the target document only (never the corpus).
  const sentiments = opts.sentiment
    ? documentSentiments(texts, maxN, usePos)
    : null

  // Document frequency across the corpus (target counts as one document).
  const df = new Map<string, number>()
  for (const key of target.keys()) df.set(key, 1)
  for (const doc of corpus) {
    const docTerms = documentTerms(doc, maxN, usePos)
    for (const key of docTerms.keys()) {
      if (target.has(key)) df.set(key, (df.get(key) ?? 1) + 1)
    }
  }
  const N = corpus.length + 1

  const scored: WordFrequency[] = Array.from(target.entries()).map(([key, agg]) => {
    const idf = Math.log((N + 1) / ((df.get(key) ?? 1) + 1)) + 1
    const tf = 1 + Math.log(agg.count)
    const score = tf * idf * phraseBoost(agg.n)

    // Display form = most frequently observed surface spelling.
    let word = key
    let best = -1
    for (const [surface, count] of agg.surfaces) {
      if (count > best) {
        best = count
        word = surface
      }
    }

    let sentiment = 0
    let label: SentimentLabel = 'neutral'
    const sa = sentiments?.get(key)
    if (sa && sa.n > 0) {
      sentiment = sa.sum / sa.n
      const variance = Math.max(0, sa.sumSq / sa.n - sentiment * sentiment)
      label = sentimentLabel(sentiment, Math.sqrt(variance), sa.n)
    }

    return {
      word,
      key,
      count: agg.count,
      score,
      weight: 1,
      n: agg.n,
      surfaceForms: Array.from(agg.surfaces.keys()),
      sentiment,
      sentimentLabel: label,
    }
  })

  scored.sort(
    (a, b) => b.score - a.score || b.count - a.count || a.word.localeCompare(b.word),
  )
  const top = scored.slice(0, topN)

  const maxScore = top[0]?.score ?? 1
  const minScore = top[top.length - 1]?.score ?? 1
  for (const term of top) {
    if (maxScore > minScore) {
      term.weight = 1 + Math.round(((term.score - minScore) / (maxScore - minScore)) * 4)
    } else {
      term.weight = 3 // uniform scores -> middle weight
    }
  }

  return top
}
