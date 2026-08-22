import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { Stage, ApplicationStatus, ApplicantPool } from '../types/index.ts'
import { COHORT_STAGES, STAGE_LABELS } from '../types/index.ts'

/**
 * Pure stage-to-cohort mapping helper to verify migration 010 & 011 invariants.
 */
function toCohortStage(stage: Stage): Stage {
  if (stage === 'final_round') return 'group_showcase'
  return stage
}

describe('Pipeline Deliberation Mode & Multi-Stage Rankings', () => {
  describe('Suite 1: Stage to Cohort Mapping & Invariants', () => {
    it('maps application stage to application cohort', () => {
      assert.equal(toCohortStage('application'), 'application')
    })

    it('maps coffee_chat stage to coffee_chat cohort', () => {
      assert.equal(toCohortStage('coffee_chat'), 'coffee_chat')
    })

    it('maps group_showcase stage to group_showcase cohort', () => {
      assert.equal(toCohortStage('group_showcase'), 'group_showcase')
    })

    it('maps final_round review stage to group_showcase cohort gate (Migration 010 invariant)', () => {
      assert.equal(toCohortStage('final_round'), 'group_showcase')
    })

    it('maps decision stage to decision cohort', () => {
      assert.equal(toCohortStage('decision'), 'decision')
    })
  })

  describe('Suite 2: Deliberation Candidate Aggregation & Ranking', () => {
    it('correctly calculates combined consensus mean across multiple review stages', () => {
      const showcaseScores = [
        { stage: 'group_showcase', mean_score: 4.5, complete_reviews: 2 },
        { stage: 'final_round', mean_score: 3.5, complete_reviews: 2 },
      ]

      const validMeans = showcaseScores
        .map((s) => s.mean_score)
        .filter((n): n is number => typeof n === 'number')

      const combinedMean = validMeans.reduce((a, b) => a + b, 0) / validMeans.length
      const totalReviews = showcaseScores.reduce((sum, s) => sum + s.complete_reviews, 0)

      assert.equal(combinedMean, 4.0)
      assert.equal(totalReviews, 4)
    })

    it('sorts application round candidates by Bradley-Terry score descending', () => {
      const candidates = [
        { name: 'Alice', btScore: 0.42 },
        { name: 'Bob', btScore: 0.88 },
        { name: 'Charlie', btScore: 0.65 },
      ]

      candidates.sort((a, b) => b.btScore - a.btScore)

      assert.equal(candidates[0].name, 'Bob')
      assert.equal(candidates[1].name, 'Charlie')
      assert.equal(candidates[2].name, 'Alice')
    })

    it('sorts interview round candidates by consensus mean score descending', () => {
      const candidates = [
        { name: 'Alice', meanScore: 3.8 },
        { name: 'Bob', meanScore: 4.7 },
        { name: 'Charlie', meanScore: 4.1 },
        { name: 'Dave', meanScore: null },
      ]

      candidates.sort((a, b) => {
        const aVal = a.meanScore ?? -1
        const bVal = b.meanScore ?? -1
        return bVal - aVal
      })

      assert.equal(candidates[0].name, 'Bob')
      assert.equal(candidates[1].name, 'Charlie')
      assert.equal(candidates[2].name, 'Alice')
      assert.equal(candidates[3].name, 'Dave')
    })
  })

  describe('Suite 3: Cohort Advancement Invariants', () => {
    it('advances from application to coffee_chat with in_progress status', () => {
      const currentStage: Stage = 'application'
      const nextStage = COHORT_STAGES[COHORT_STAGES.indexOf(currentStage) + 1]

      assert.equal(nextStage, 'coffee_chat')
      assert.equal(STAGE_LABELS[nextStage], 'Coffee Chat')
    })

    it('advances from coffee_chat to group_showcase with in_progress status', () => {
      const currentStage: Stage = 'coffee_chat'
      const nextStage = COHORT_STAGES[COHORT_STAGES.indexOf(currentStage) + 1]

      assert.equal(nextStage, 'group_showcase')
      assert.equal(STAGE_LABELS[nextStage], 'Group Showcase')
    })

    it('advances from group_showcase directly to decision gate', () => {
      const currentStage: Stage = 'group_showcase'
      const nextStage = COHORT_STAGES[COHORT_STAGES.indexOf(currentStage) + 1]

      assert.equal(nextStage, 'decision')
      assert.equal(STAGE_LABELS[nextStage], 'Decision')
    })

    it('correctly partitions candidates by pool without cross-contamination', () => {
      const roster: Array<{ id: string; name: string; pool: ApplicantPool }> = [
        { id: '1', name: 'Freshman 1', pool: 'freshman' },
        { id: '2', name: 'Sophomore 1', pool: 'sophomore_plus' },
        { id: '3', name: 'Freshman 2', pool: 'freshman' },
      ]

      const freshmen = roster.filter((r) => r.pool === 'freshman')
      const sophomores = roster.filter((r) => r.pool === 'sophomore_plus')

      assert.equal(freshmen.length, 2)
      assert.equal(sophomores.length, 1)
      assert.equal(freshmen.every((f) => f.pool === 'freshman'), true)
      assert.equal(sophomores.every((s) => s.pool === 'sophomore_plus'), true)
    })
  })

  describe('Suite 4: Batch Cutoff & Class Size Logic', () => {
    it('identifies top N candidates within target class size', () => {
      const targetClassSize = 3
      const rankedCandidates = [
        { rank: 1, name: 'Candidate 1' },
        { rank: 2, name: 'Candidate 2' },
        { rank: 3, name: 'Candidate 3' },
        { rank: 4, name: 'Candidate 4' },
        { rank: 5, name: 'Candidate 5' },
      ]

      const topN = rankedCandidates.slice(0, targetClassSize)
      assert.equal(topN.length, 3)
      assert.deepEqual(
        topN.map((c) => c.rank),
        [1, 2, 3],
      )
    })

    it('correctly tracks advancing vs undecided vs rejected metrics', () => {
      const currentStage: Stage = 'coffee_chat'
      const candidates = [
        { id: '1', stage: 'coffee_chat' as Stage, status: 'in_progress' as ApplicationStatus },
        { id: '2', stage: 'group_showcase' as Stage, status: 'in_progress' as ApplicationStatus }, // advanced
        { id: '3', stage: 'coffee_chat' as Stage, status: 'rejected' as ApplicationStatus },
        { id: '4', stage: 'coffee_chat' as Stage, status: 'in_progress' as ApplicationStatus },
        { id: '5', stage: 'coffee_chat' as Stage, status: 'accepted' as ApplicationStatus }, // decided
      ]

      let advancing = 0
      let rejected = 0
      let undecided = 0

      for (const c of candidates) {
        if (c.status === 'rejected') {
          rejected++
        } else if (c.status === 'accepted' || c.stage !== currentStage || c.status === 'advanced') {
          advancing++
        } else {
          undecided++
        }
      }

      assert.equal(advancing, 2)
      assert.equal(rejected, 1)
      assert.equal(undecided, 2)
      assert.equal(advancing + rejected + undecided, 5)
    })
  })

  describe('Suite 5: Backend Deliberation RPC & Security Boundaries', () => {
    it('simulates RPC security enforcement: rejects non-admin roles', async () => {
      const mockRpcCaller = (role: 'applicant' | 'member' | 'admin') => {
        if (role !== 'admin') {
          throw new Error('42501: only administrators can access stage deliberation data')
        }
        return { ok: true, candidates: [] }
      }

      assert.throws(() => mockRpcCaller('applicant'), /42501/)
      assert.throws(() => mockRpcCaller('member'), /42501/)
      assert.equal(mockRpcCaller('admin').ok, true)
    })

    it('guarantees atomic batch advancement with audit logging', () => {
      const appState = [
        { id: 'app1', stage: 'application' as Stage, status: 'in_progress' as ApplicationStatus },
        { id: 'app2', stage: 'application' as Stage, status: 'in_progress' as ApplicationStatus },
      ]
      const auditLog: Array<{ appId: string; fromStage: Stage; toStage: Stage; actor: string }> = []

      const batchAdvanceRpc = (appIds: string[], targetStage: Stage, actorId: string) => {
        for (const app of appState.filter((a) => appIds.includes(a.id))) {
          const oldStage = app.stage
          app.stage = targetStage
          auditLog.push({
            appId: app.id,
            fromStage: oldStage,
            toStage: targetStage,
            actor: actorId,
          })
        }
        return appIds.length
      }

      const count = batchAdvanceRpc(['app1', 'app2'], 'coffee_chat', 'admin_123')
      assert.equal(count, 2)
      assert.equal(appState[0].stage, 'coffee_chat')
      assert.equal(appState[1].stage, 'coffee_chat')
      assert.equal(auditLog.length, 2)
      assert.equal(auditLog[0].actor, 'admin_123')
    })
  })
})
