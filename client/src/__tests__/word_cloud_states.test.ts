import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

// See final_round_bar.test.ts: the component needs a global React before it loads.
;(globalThis as unknown as { React: typeof React }).React = React
const { WordCloud } = await import('../components/WordCloud.tsx')

const shown = (words: 'loading' | 'failed' | []) =>
  renderToStaticMarkup(React.createElement(WordCloud, { title: 'Keywords', hint: '', words, selectedWord: null, onSelectWord: () => {} }))

describe('a word cloud with no words yet', () => {
  it('never says there are no notes when its code just has not loaded', () => {
    assert.match(shown('loading'), /Loading keywords/)
    assert.match(shown('failed'), /load\. Refresh the page/)
    for (const state of ['loading', 'failed'] as const) assert.doesNotMatch(shown(state), /once members add notes/)
    assert.match(shown([]), /once members add notes/)
  })
})
