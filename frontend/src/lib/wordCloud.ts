/**
 * Natural language tokenization and keyword extraction utility
 * for member review notes in Deliberation.
 */

export interface WordFrequency {
  word: string
  count: number
  /** Normalized visual weight scale 1 (lowest) to 5 (highest) */
  weight: number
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

/**
 * Strips zero-width characters, punctuation, and splits into clean lowercase tokens.
 */
export function tokenizeText(text: string): string[] {
  if (!text) return []

  // Remove zero-width characters and normalize
  const cleaned = text
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .normalize('NFKD')

  // Replace punctuation/hyphens/quotes with whitespace while preserving letters & numbers
  const words = cleaned
    .replace(/['’]/g, '') // strip apostrophes inside contractions (e.g. don't -> dont)
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w) && !/^\d+$/.test(w))

  return words
}

/**
 * Extracts top descriptive keywords with normalized weights from a collection of note texts.
 */
export function extractKeywords(
  texts: (string | null | undefined)[],
  topN = 25,
): WordFrequency[] {
  const counts = new Map<string, number>()

  for (const t of texts) {
    if (!t) continue
    const tokens = tokenizeText(t)
    for (const token of tokens) {
      counts.set(token, (counts.get(token) ?? 0) + 1)
    }
  }

  if (counts.size === 0) return []

  const sorted = Array.from(counts.entries())
    .map(([word, count]) => ({ word, count }))
    .sort((a, b) => b.count - a.count || a.word.localeCompare(b.word))
    .slice(0, topN)

  const maxCount = sorted[0]?.count ?? 1
  const minCount = sorted[sorted.length - 1]?.count ?? 1

  return sorted.map(({ word, count }) => {
    let weight = 1
    if (maxCount > minCount) {
      weight = 1 + Math.round(((count - minCount) / (maxCount - minCount)) * 4)
    } else {
      weight = 3 // default middle weight if all have equal frequency
    }
    return { word, count, weight }
  })
}
