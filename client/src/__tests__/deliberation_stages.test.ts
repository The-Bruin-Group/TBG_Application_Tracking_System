import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { Stage } from '../types/index.ts'
import { COHORT_STAGES, STAGE_ORDER } from '../types/index.ts'
import { toCohortStage } from '../api/deliberation.ts'
import { showsResume } from '../components/deliberation/DeliberationResumePanel.tsx'

// What survived of milestone5_deliberation (#127): the two rules in it that the
// app actually runs. The rest re-implemented sorting, means and RPCs inside
// the test, so it passed whatever the app did.

describe('toCohortStage', () => {
  it('maps the final round onto the group_showcase cohort and leaves the rest alone', () => {
    assert.equal(toCohortStage('final_round'), 'group_showcase')
    for (const stage of ['application', 'coffee_chat', 'group_showcase', 'decision'] as Stage[]) {
      assert.equal(toCohortStage(stage), stage)
    }
  })

  it('always lands on a cohort stage', () => {
    for (const stage of STAGE_ORDER) {
      assert.ok(COHORT_STAGES.includes(toCohortStage(stage)), `${stage} -> ${toCohortStage(stage)}`)
    }
  })
})

describe('showsResume', () => {
  // The dossier offers the resume during the Application round only. From
  // Coffee Chat on, the room deliberates on what members saw in person.
  const url = 'https://storage.example/signed/resume.pdf'

  it('offers the resume in the Application round, and only when there is one', () => {
    assert.equal(showsResume('application', url), true)
    assert.equal(showsResume('application', null), false)
    assert.equal(showsResume('application', undefined), false)
    assert.equal(showsResume('application', ''), false)
  })

  it('withholds the resume in every later round even when one is signed', () => {
    for (const stage of ['coffee_chat', 'group_showcase', 'final_round', 'decision'] as Stage[]) {
      assert.equal(showsResume(stage, url), false, `${stage} must not offer the resume`)
    }
  })
})
