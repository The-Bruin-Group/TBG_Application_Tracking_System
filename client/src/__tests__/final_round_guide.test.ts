import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

// tsx compiles .tsx here with the classic JSX transform (React.createElement),
// not the app's react-jsx, so the components need a global React before they
// are loaded — hence the dynamic imports after this line.
;(globalThis as unknown as { React: typeof React }).React = React
const { FinalRoundGuidelines } = await import('../components/grading/FinalRoundGuidelines.tsx')
const { FinalRoundRubric } = await import('../components/grading/FinalRoundRubric.tsx')
const { createElement } = React

const guidelines = renderToStaticMarkup(
  createElement(FinalRoundGuidelines, { onClose: () => {} }),
)
const rubric = renderToStaticMarkup(createElement(FinalRoundRubric, { onClose: () => {} }))

/** Decode the entities renderToStaticMarkup escapes, so copy asserts read plainly. */
function text(html: string): string {
  return html
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
}

describe('Final round guidelines panel', () => {
  it('runs behavioral, then case, then fun questions', () => {
    const behavioral = guidelines.indexOf('Behavioral')
    const theCase = guidelines.indexOf('2 ·')
    const fun = guidelines.indexOf('Fun questions')

    assert.ok(behavioral > -1 && theCase > -1 && fun > -1, 'all three sections render')
    assert.ok(behavioral < theCase, 'behavioral comes before the case')
    assert.ok(theCase < fun, 'the case comes before the fun questions')
  })

  it('carries the conduct guidance and the timing', () => {
    const body = text(guidelines)
    assert.match(body, /10 to 15 min behavioral, 15 to 20 min case/)
    assert.match(body, /feel welcomed in the interview/)
    assert.match(body, /Stay neutral/)
    assert.match(body, /Provide feedback at the end/)
  })

  it('asks the three must-ask questions in the document order', () => {
    const body = text(guidelines)
    const resume = body.indexOf('Walk me through your resume')
    const consulting = body.indexOf('Why consulting?')
    const tbg = body.indexOf('Why TBG?')

    assert.ok(resume > -1 && consulting > -1 && tbg > -1, 'all three are asked')
    assert.ok(resume < consulting, 'the resume walkthrough is first')
    assert.ok(
      consulting < tbg,
      'Why consulting precedes Why TBG, which its skip rule depends on',
    )
  })

  it('offers eight behavioral questions to choose two from', () => {
    assert.match(guidelines, />Choose 2</)
    assert.match(guidelines, /time you worked on a team/)
    assert.match(guidelines, /time you showed leadership/)
    assert.match(text(guidelines), /failed and overcame a situation/)
  })

  it('tells the interviewer to guide but not answer the case', () => {
    assert.match(guidelines, /do not provide them with the answer/)
    assert.match(guidelines, /15 to 20 minutes/)
  })

  it('offers the fun questions as a choice of one or two', () => {
    assert.match(guidelines, /Choose 1 to 2 depending on how they are doing on time/)
    assert.match(guidelines, /spirit animal/)
    assert.match(guidelines, /Halloween costume/)
  })

  it('does not say the case prompt lives elsewhere, and does not mark a section unscored', () => {
    assert.doesNotMatch(guidelines, /handed out separately|does not live in the ATS/)
    assert.doesNotMatch(guidelines, /Not scored/)
  })

  it('does not label any section with the categories it scores', () => {
    assert.doesNotMatch(guidelines, /Scores:/)
  })
})

describe('Final round rubric panel', () => {
  it('breaks down all three sections, headed as the score cards label them', () => {
    assert.match(rubric, />Walk Me Through Your Resume</)
    assert.match(rubric, />Behavioral</)
    assert.match(rubric, />Case</)
    assert.doesNotMatch(rubric, /Other Behavioral Questions/)
  })

  it('gives every section five bands, fifteen in all', () => {
    const bands = rubric.match(/text-sm font-semibold text-slate-900">(High|High Maybe|Maybe|Low Maybe|Low)</g)
    assert.equal(bands?.length, 15)
  })

  it('carries the officers wording at the top and bottom of each section', () => {
    const body = text(rubric)

    assert.match(body, /Went above and beyond explaining the experiences on their resume/)
    assert.match(body, /Could not explain the experiences on their resume/)

    assert.match(body, /Gave relevant and unique responses to "Why TBG" and "Why Consulting"/)
    assert.match(body, /was mean\/rude to the interviewer/)

    assert.match(body, /Common sense checked their final answer/)
    assert.match(body, /Did not have any understanding of casing/)
  })

  it('uses the generic casing column, not one case\'s answer key', () => {
    assert.doesNotMatch(rubric, /payback period|revenue streams|value a business/)
  })

  it('omits the section weightings', () => {
    assert.doesNotMatch(rubric, /20%|40%/)
  })
})

describe('Both panels', () => {
  it('use no em dashes', () => {
    assert.doesNotMatch(guidelines, /—/, 'guidelines are free of em dashes')
    assert.doesNotMatch(rubric, /—/, 'the rubric is free of em dashes')
  })
})
