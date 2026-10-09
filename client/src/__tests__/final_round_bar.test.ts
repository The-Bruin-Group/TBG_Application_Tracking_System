import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Application } from '../types/index.ts'

// tsx compiles .tsx here with the classic JSX transform (React.createElement),
// not the app's react-jsx, so the component needs a global React before it is
// loaded — hence the dynamic import after this line.
;(globalThis as unknown as { React: typeof React }).React = React
const { FinalRoundBar } = await import('../components/grading/GradingNav.tsx')
const { createElement } = React

const app = {
  id: 'a1',
  full_name: 'Chen Wei',
  major: 'Business Economics',
  grad_year: 2029,
} as unknown as Application

const html = renderToStaticMarkup(createElement(FinalRoundBar, { app, onPick: () => {} }))

const withPanels = renderToStaticMarkup(
  createElement(FinalRoundBar, {
    app,
    onPick: () => {},
    onOpenGuidelines: () => {},
    onOpenRubric: () => {},
  }),
)

describe('Final round candidate bar', () => {
  it('names the candidate', () => {
    assert.match(html, /Chen Wei/)
    assert.match(html, /Business Economics · Class of 2029/)
  })

  it('offers "Pick Candidate" to open the list', () => {
    assert.match(html, />Pick Candidate</)
  })

  it('has no prev/next arrows and no count', () => {
    assert.doesNotMatch(html, /Previous applicant|Next applicant/)
    assert.doesNotMatch(html, /\d+\s*\/\s*\d+/, 'no "3 / 12" style position or count')
  })

  it('offers no reference panels unless the round has them', () => {
    assert.doesNotMatch(html, />Guidelines</)
    assert.doesNotMatch(html, />Rubric</)
  })

  it('puts Guidelines and Rubric to the left of Pick Candidate', () => {
    const guidelines = withPanels.indexOf('>Guidelines<')
    const rubric = withPanels.indexOf('>Rubric<')
    const pick = withPanels.indexOf('>Pick Candidate<')

    assert.ok(guidelines > -1 && rubric > -1, 'both panels are offered')
    assert.ok(guidelines < rubric, 'Guidelines comes before Rubric')
    assert.ok(rubric < pick, 'both come before Pick Candidate')
  })
})
