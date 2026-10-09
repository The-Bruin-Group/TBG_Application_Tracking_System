import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Application, Review, RubricBand } from '../types/index.ts'
import type { GradeCategory } from '../components/grading/GradingPane.tsx'

// tsx compiles .tsx here with the classic JSX transform (React.createElement),
// not the app's react-jsx, so the component needs a global React before it is
// loaded — hence the dynamic import after this line.
;(globalThis as unknown as { React: typeof React }).React = React
const { GradingPane } = await import('../components/grading/GradingPane.tsx')
const { createElement } = React

// The pane renders the candidate's material beside the scores, so the fixture
// carries what InterviewContext and ResumeDocument read: the resume and the
// written answers.
const app = {
  id: 'a1',
  full_name: 'Chen Wei',
  major: 'Business Economics',
  grad_year: 2029,
  stage: 'final_round',
  submitted_at: '2026-09-01T00:00:00.000Z',
  resume_url: 'https://example.invalid/resume.pdf',
  resume_sync_status: null,
  resume_is_name_blocked: false,
  responses: [],
} as unknown as Application

const review = {
  id: 'r1',
  application_id: 'a1',
  reviewer_id: 'u1',
  stage: 'final_round',
  scores: { resume_walkthrough: null, behavioral: null, case: null },
  note_fields: {},
  submitted_at: null,
} as unknown as Review

/** The live rounds' bands: titles only, every detail empty. Mirrors the seed. */
const INTERVIEW_BANDS: RubricBand[] = [
  { score: 5, title: 'High', detail: '' },
  { score: 4, title: 'High Maybe', detail: '' },
  { score: 3, title: 'Maybe', detail: '' },
  { score: 2, title: 'Low Maybe', detail: '' },
  { score: 1, title: 'Low', detail: '' },
]

const FINAL_ROUND_CATEGORIES: GradeCategory[] = [
  { id: 'resume_walkthrough', label: 'Walk Me Through Your Resume' },
  { id: 'behavioral', label: 'Behavioral' },
  { id: 'case', label: 'Case' },
]

function render(overrides: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(
    createElement(GradingPane, {
      app,
      review,
      reviewerId: 'u1',
      stage: 'final_round',
      categories: FINAL_ROUND_CATEGORIES,
      guidance: INTERVIEW_BANDS,
      noteFields: [{ id: 'notes', label: 'Notes' }],
      onSaved: () => {},
      onNext: () => {},
      isMember: false,
      onOpenQueue: () => {},
      onQueuePrev: () => {},
      onQueueNext: () => {},
      hasPrev: false,
      hasNext: false,
      queuePosition: 1,
      queueLength: 1,
      ...overrides,
    } as never),
  )
}

const finalRound = render()

const application = render({
  stage: 'application',
  app: { ...app, stage: 'application' },
  categories: [{ id: 'resume', label: 'Resume' }] as GradeCategory[],
  guidance: [
    { score: 5, title: 'High', detail: 'A standout resume.' },
    { score: 1, title: 'Low', detail: 'Does not clear the bar.' },
  ] as RubricBand[],
  review: { ...review, stage: 'application', scores: { resume: null } },
})

describe('Final round scoring column', () => {
  it('gives each category a radiogroup rather than an expanded list', () => {
    const groups = finalRound.match(/role="radiogroup"/g)
    assert.equal(groups?.length, 3, 'one per category')
  })

  it('offers all five scores in every group', () => {
    const radios = finalRound.match(/role="radio"/g)
    assert.equal(radios?.length, 15, 'five per category, three categories')
  })

  it('labels each group with the category, matching the rubric panel headings', () => {
    assert.match(finalRound, /Walk Me Through Your Resume/)
    assert.match(finalRound, /Behavioral/)
    assert.match(finalRound, /Case/)
  })

  it('keeps each band title reachable without the expanded rows', () => {
    // aria-label and title carry the wording the tall list used to print.
    for (const band of ['High Maybe', 'Low Maybe', 'Maybe', 'High', 'Low']) {
      assert.ok(
        finalRound.includes(`title="${band}"`),
        `${band} is still named on its control`,
      )
    }
  })

  it('does not repeat the round name on every category heading', () => {
    assert.doesNotMatch(finalRound, /Final Round Rubric - /)
  })

  it('says nothing is scored yet', () => {
    const notScored = finalRound.match(/Not scored/g)
    assert.equal(notScored?.length, 3)
  })
})

describe('Application round scoring column', () => {
  it('keeps the expanded list, whose bands carry detail worth the height', () => {
    assert.doesNotMatch(application, /role="radiogroup"/)
    assert.match(application, /A standout resume\./)
    assert.match(application, /Does not clear the bar\./)
  })
})
