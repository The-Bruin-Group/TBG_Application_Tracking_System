import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { applicantFacingStage, applicantFacingStatus } from '../data/autoReject'
import { ApplicationStatusEnum, StageEnum } from '../types'

/**
 * Before the Decision round, someone already decided sees exactly what someone
 * undecided at the same point sees. There are few enough cases to try them all.
 */
const view = (stage: string, status: string, cycleStage: string) => ({
  stage: applicantFacingStage(stage, cycleStage),
  status: applicantFacingStatus(status, cycleStage),
})
const ROUND: Record<string, number> = { application: 0, coffee_chat: 1, group_showcase: 2, final_round: 2, decision: 3 }

describe('no early hint of a decision, in every case there is', () => {
  it('a decided applicant looks undecided until the Decision round', () => {
    for (const cycleStage of StageEnum.options.filter((s) => s !== 'decision')) {
      for (const stage of StageEnum.options) {
        for (const status of ApplicationStatusEnum.options.filter((s) => s !== 'withdrawn')) {
          assert.deepEqual(view(stage, status, cycleStage), view(stage, 'in_progress', cycleStage), `${stage}/${status} during ${cycleStage}`)
        }
      }
    }
  })

  it('nobody is shown a round the cycle has not reached', () => {
    for (const cycleStage of StageEnum.options) {
      for (const stage of StageEnum.options) {
        assert.ok(ROUND[view(stage, 'in_progress', cycleStage).stage] <= ROUND[cycleStage], `${stage} during ${cycleStage}`)
      }
    }
  })

  it('the Decision round shows the real decision', () => {
    for (const status of ApplicationStatusEnum.options) assert.equal(view('decision', status, 'decision').status, status)
  })
})
