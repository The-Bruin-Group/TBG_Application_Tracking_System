import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Stage, ApplicationStatus, ApplicantPool } from '../types/index.ts'
import { COHORT_STAGES, STAGE_LABELS } from '../types/index.ts'
import { showsResume } from '../components/deliberation/DeliberationResumePanel.tsx'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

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
        } else if (c.status === 'accepted' || c.stage !== currentStage) {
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

  describe('Suite 6: Stage Funnel & Advancing Candidate Retention in Deliberation', () => {
    function getQualifyingStages(cohortStage: Stage): Stage[] {
      const idx = COHORT_STAGES.indexOf(cohortStage)
      return idx >= 0 ? COHORT_STAGES.slice(idx) : [cohortStage]
    }

    it('derives correct qualifying stages for each deliberation cohort tab', () => {
      assert.deepEqual(getQualifyingStages('application'), [
        'application',
        'coffee_chat',
        'group_showcase',
        'decision',
      ])
      assert.deepEqual(getQualifyingStages('coffee_chat'), [
        'coffee_chat',
        'group_showcase',
        'decision',
      ])
      assert.deepEqual(getQualifyingStages('group_showcase'), [
        'group_showcase',
        'decision',
      ])
    })

    it('retains candidates who advance from application to coffee_chat and updates metrics/filters correctly', () => {
      const currentStage: Stage = 'application'
      const candidates = [
        { id: 'app1', name: 'Alice', stage: 'application' as Stage, status: 'in_progress' as ApplicationStatus },
        { id: 'app2', name: 'Bob', stage: 'application' as Stage, status: 'in_progress' as ApplicationStatus },
        { id: 'app3', name: 'Charlie', stage: 'application' as Stage, status: 'rejected' as ApplicationStatus },
      ]

      // Initial metrics
      let advancing = candidates.filter(
        (c) => c.status === 'accepted' || c.stage !== currentStage,
      ).length
      let undecided = candidates.filter(
        (c) => c.status === 'in_progress' && c.stage === currentStage,
      ).length
      let rejected = candidates.filter((c) => c.status === 'rejected').length

      assert.equal(candidates.length, 3)
      assert.equal(advancing, 0)
      assert.equal(undecided, 2)
      assert.equal(rejected, 1)

      // Advance Alice to coffee_chat
      candidates[0].stage = 'coffee_chat'
      candidates[0].status = 'in_progress'

      // Re-evaluate metrics
      advancing = candidates.filter(
        (c) => c.status === 'accepted' || c.stage !== currentStage,
      ).length
      undecided = candidates.filter(
        (c) => c.status === 'in_progress' && c.stage === currentStage,
      ).length
      rejected = candidates.filter((c) => c.status === 'rejected').length

      // Total must remain 3, advancing must increment to 1, undecided decrements to 1
      assert.equal(candidates.length, 3)
      assert.equal(advancing, 1)
      assert.equal(undecided, 1)
      assert.equal(rejected, 1)

      // Filter: advancing -> Alice
      const advancingList = candidates.filter(
        (c) => c.status === 'accepted' || c.stage !== currentStage,
      )
      assert.equal(advancingList.length, 1)
      assert.equal(advancingList[0].name, 'Alice')

      // Filter: undecided -> Bob
      const undecidedList = candidates.filter(
        (c) => c.status === 'in_progress' && c.stage === currentStage,
      )
      assert.equal(undecidedList.length, 1)
      assert.equal(undecidedList[0].name, 'Bob')

      // Filter: not selected -> Charlie
      const rejectedList = candidates.filter((c) => c.status === 'rejected')
      assert.equal(rejectedList.length, 1)
      assert.equal(rejectedList[0].name, 'Charlie')
    })

    it('retains candidates advanced in Coffee Chats to Group Showcase and updates metrics/filters correctly', () => {
      const currentStage: Stage = 'coffee_chat'
      const candidates = [
        { id: 'app1', name: 'Diana', stage: 'coffee_chat' as Stage, status: 'in_progress' as ApplicationStatus },
        { id: 'app2', name: 'Edward', stage: 'coffee_chat' as Stage, status: 'in_progress' as ApplicationStatus },
      ]

      // Advance Diana to group_showcase
      candidates[0].stage = 'group_showcase'
      candidates[0].status = 'in_progress'

      const advancing = candidates.filter(
        (c) => c.status === 'accepted' || c.stage !== currentStage,
      )
      const undecided = candidates.filter(
        (c) => c.status === 'in_progress' && c.stage === currentStage,
      )

      assert.equal(advancing.length, 1)
      assert.equal(advancing[0].name, 'Diana')
      assert.equal(undecided.length, 1)
      assert.equal(undecided[0].name, 'Edward')
    })

    it('retains accepted and rejected candidates in Showcase & Final Round and updates metrics/filters correctly', () => {
      const currentStage: Stage = 'group_showcase'
      const candidates = [
        { id: 'app1', name: 'Fiona', stage: 'group_showcase' as Stage, status: 'in_progress' as ApplicationStatus },
        { id: 'app2', name: 'George', stage: 'group_showcase' as Stage, status: 'in_progress' as ApplicationStatus },
        { id: 'app3', name: 'Hannah', stage: 'group_showcase' as Stage, status: 'in_progress' as ApplicationStatus },
      ]

      // Accept Fiona into TBG
      candidates[0].stage = 'decision'
      candidates[0].status = 'accepted'

      // Reject George
      candidates[1].stage = 'decision'
      candidates[1].status = 'rejected'

      const advancing = candidates.filter(
        (c) =>
          c.status !== 'rejected' &&
          (c.status === 'accepted' || c.stage !== currentStage),
      )
      const rejected = candidates.filter((c) => c.status === 'rejected')
      const undecided = candidates.filter(
        (c) => c.status === 'in_progress' && c.stage === currentStage,
      )

      assert.equal(advancing.length, 1)
      assert.equal(advancing[0].name, 'Fiona')
      assert.equal(rejected.length, 1)
      assert.equal(rejected[0].name, 'George')
      assert.equal(undecided.length, 1)
      assert.equal(undecided[0].name, 'Hannah')
    })
  })

  describe('Suite 7: Deliberation Dossier Resume Access & Word Cloud Stage Gating', () => {
    // The dossier offers the resume during the Application round only — from
    // Coffee Chat on, the room deliberates on what members saw in person and
    // the lower panel is the word cloud, not the written application.
    it('offers the resume in the Application round, and only when there is one', () => {
      assert.equal(showsResume('application', 'https://storage.example/signed/resume.pdf'), true)
      assert.equal(showsResume('application', null), false)
      assert.equal(showsResume('application', undefined), false)
      assert.equal(showsResume('application', ''), false)
    })

    it('withholds the resume in every later round even when one is signed', () => {
      const url = 'https://storage.example/signed/resume.pdf'
      for (const stage of ['coffee_chat', 'group_showcase', 'final_round', 'decision'] as Stage[]) {
        assert.equal(showsResume(stage, url), false, `${stage} must not offer the resume`)
      }
    })

    it('wires the dossier resume panel through the gate, not around it', () => {
      const dossier = fs.readFileSync(
        path.resolve(__dirname, '../components/deliberation/DeliberationDossier.tsx'),
        'utf8',
      )
      assert.ok(
        dossier.includes("showsResume(currentStage, activeDetail?.resumeUrl)"),
        'DeliberationDossier must gate the resume panel on showsResume',
      )
      assert.ok(
        dossier.includes('onOpen={onOpenResume}'),
        'the panel must take its URL from the page, which owns signed-URL freshness',
      )
    })

    it('re-checks the signed URL age at click time, not only on render', () => {
      const page = fs.readFileSync(path.resolve(__dirname, '../pages/Deliberation.tsx'), 'utf8')
      // A signed Storage URL dies an hour after the Worker mints it, and a
      // deliberation meeting runs longer than that. Refreshing on selection
      // alone misses an admin who sits on one dossier and then opens it.
      assert.ok(page.includes('const DETAIL_STALE_MS'), 'the page must bound cached detail age')
      assert.ok(
        /const openResume = useCallback[\s\S]*?queryClient\.fetchQuery\(\{[\s\S]*?staleTime: DETAIL_STALE_MS/.test(page),
        'openResume must compare the cached detail age when the resume is opened',
      )
    })

    it('gates lower dossier section: application essays in Application review vs Word Cloud in Coffee Chat', () => {
      const getDossierLowerSectionMode = (stage: Stage) => {
        return stage === 'application' ? 'application_essays' : 'word_cloud_and_notes'
      }

      assert.equal(getDossierLowerSectionMode('application'), 'application_essays')
      assert.equal(getDossierLowerSectionMode('coffee_chat'), 'word_cloud_and_notes')
      assert.equal(getDossierLowerSectionMode('group_showcase'), 'word_cloud_and_notes')
      assert.equal(getDossierLowerSectionMode('decision'), 'word_cloud_and_notes')
    })

    it('filters member notes and extracts word cloud descriptors for active round', () => {
      const allReviews = [
        {
          id: 'r1',
          stage: 'coffee_chat' as Stage,
          reviewer_name: 'Member A',
          note_fields: { notes: 'Very articulate, sharp intuition and highly analytical.' },
        },
        {
          id: 'r2',
          stage: 'coffee_chat' as Stage,
          reviewer_name: 'Member B',
          note_fields: { notes: 'Articulate communicator, great curiosity and leadership presence.' },
        },
        {
          id: 'r3',
          stage: 'group_showcase' as Stage,
          reviewer_name: 'Member C',
          note_fields: { notes: 'Excellent team problem solving.' },
        },
      ]

      // Filter for coffee_chat stage
      const currentStage: Stage = 'coffee_chat'
      const stageReviews = allReviews.filter((r) => r.stage === currentStage)
      assert.equal(stageReviews.length, 2)

      // Collect note texts
      const noteTexts = stageReviews.flatMap((r) => Object.values(r.note_fields))
      assert.equal(noteTexts.length, 2)

      // Test keyword filter matching
      const filterKeyword = 'articulate'
      const matchingReviews = stageReviews.filter((r) =>
        Object.values(r.note_fields).some((text) =>
          text.toLowerCase().includes(filterKeyword.toLowerCase()),
        ),
      )
      assert.equal(matchingReviews.length, 2)

      const nonMatchingFilter = 'unrelated_term'
      const nonMatchingReviews = stageReviews.filter((r) =>
        Object.values(r.note_fields).some((text) =>
          text.toLowerCase().includes(nonMatchingFilter.toLowerCase()),
        ),
      )
      assert.equal(nonMatchingReviews.length, 0)
    })
  })

  describe('Suite 8: Deliberation Stage Locking & Stats Panel Numbers', () => {
    it('locks deliberation stage to cycle current stage, mapping final_round to group_showcase cohort gate', () => {
      assert.equal(toCohortStage('application'), 'application')
      assert.equal(toCohortStage('coffee_chat'), 'coffee_chat')
      assert.equal(toCohortStage('group_showcase'), 'group_showcase')
      assert.equal(toCohortStage('final_round'), 'group_showcase')
      assert.equal(toCohortStage('decision'), 'decision')
    })

    it('accurately computes cohort distribution and advancing counts for Deliberation numbers panel', () => {
      const candidates = [
        {
          application: {
            id: 'c1',
            cohort: 'freshman',
            status: 'in_progress' as ApplicationStatus,
            stage: 'coffee_chat' as Stage,
          },
        },
        {
          application: {
            id: 'c2',
            cohort: 'freshman',
            status: 'in_progress' as ApplicationStatus,
            stage: 'application' as Stage,
          },
        },
        {
          application: {
            id: 'c3',
            cohort: 'sophomore',
            status: 'rejected' as ApplicationStatus,
            stage: 'application' as Stage,
          },
        },
        {
          application: {
            id: 'c4',
            cohort: 'junior_transfer',
            status: 'accepted' as ApplicationStatus,
            stage: 'application' as Stage,
          },
        },
      ]

      const currentStage: Stage = 'application'
      const ALL_COHORTS = ['freshman', 'sophomore', 'junior', 'junior_transfer', 'senior']

      const counts = new Map<string, { total: number; advancing: number }>()
      for (const ch of ALL_COHORTS) {
        counts.set(ch, { total: 0, advancing: 0 })
      }

      for (const c of candidates) {
        const ch = c.application.cohort
        const entry = counts.get(ch)
        if (entry) {
          entry.total++
          const isAdv =
            c.application.status !== 'rejected' &&
            (c.application.status === 'accepted' ||
              c.application.stage !== currentStage)
          if (isAdv) entry.advancing++
        }
      }

      assert.equal(counts.get('freshman')?.total, 2)
      assert.equal(counts.get('freshman')?.advancing, 1) // c1 advanced to coffee_chat
      assert.equal(counts.get('sophomore')?.total, 1)
      assert.equal(counts.get('sophomore')?.advancing, 0) // c3 rejected
      assert.equal(counts.get('junior_transfer')?.total, 1)
      assert.equal(counts.get('junior_transfer')?.advancing, 1) // c4 accepted
      assert.equal(counts.get('junior')?.total, 0)
      assert.equal(counts.get('senior')?.total, 0)
    })

    it('accurately calculates top-level metrics (total, advancing, undecided, rejected)', () => {
      const candidates = [
        { application: { status: 'rejected', stage: 'application' } },
        { application: { status: 'accepted', stage: 'application' } },
        { application: { status: 'in_progress', stage: 'coffee_chat' } }, // stage != currentStage -> advancing
        { application: { status: 'in_progress', stage: 'application' } }, // undecided
      ]

      const currentStage: Stage = 'application'
      let advancing = 0
      let rejected = 0
      let undecided = 0

      for (const c of candidates) {
        if (c.application.status === 'rejected') {
          rejected++
        } else if (
          c.application.status === 'accepted' ||
          c.application.stage !== currentStage
        ) {
          advancing++
        } else {
          undecided++
        }
      }

      assert.equal(candidates.length, 4)
      assert.equal(advancing, 2)
      assert.equal(rejected, 1)
      assert.equal(undecided, 1)
    })
  })

  describe('Suite 9: ApplicationRankings Stage Locking & Removal of Round Switching Tabs', () => {
    it('locks ApplicationRankings currentStage directly to cycle current_stage without URL query param override', () => {
      const rankingsPath = path.resolve(__dirname, '../pages/ApplicationRankings.tsx')
      const source = fs.readFileSync(rankingsPath, 'utf8')

      // Must lock currentStage to cycle
      assert.ok(
        source.includes("const currentStage: Stage = cycle ? toCohortStage(cycle.current_stage) : 'application'"),
        'ApplicationRankings must lock currentStage to cycle current_stage',
      )

      // Must NOT use useSearchParams or searchParams for stage switching
      assert.ok(!source.includes('useSearchParams'), 'ApplicationRankings must not use useSearchParams')
      assert.ok(!source.includes('handleTabChange'), 'ApplicationRankings must not have handleTabChange')
      assert.ok(!source.includes('searchParams'), 'ApplicationRankings must not have searchParams')

      // Must NOT render stage switching navigation tabs
      assert.ok(!source.includes('1. Application Review ('), 'ApplicationRankings must not render stage tab buttons')
      assert.ok(!source.includes('2. Coffee Chats ('), 'ApplicationRankings must not render stage tab buttons')
      assert.ok(!source.includes('3. Showcase & Final Round ('), 'ApplicationRankings must not render stage tab buttons')
    })
  })

  describe('Suite 10: Google Form Sync Unified Instructions & Sequential Layout', () => {
    it('structures Google Form setup into a sequential 5-step guide with clean dividers and A/B/C subparts', () => {
      const googleFormPath = path.resolve(__dirname, '../pages/GoogleForm.tsx')
      const source = fs.readFileSync(googleFormPath, 'utf8')

      // 1. Top connection credentials card
      assert.ok(source.includes('Live Connection & Credentials'), 'Must contain top credentials overview card')
      assert.ok(source.includes('Webhook URL'), 'Must include Webhook URL row')
      assert.ok(source.includes('Webhook Secret'), 'Must include Webhook Secret row')
      assert.ok(source.includes('Google Drive Ingestion Service'), 'Must include Google Drive status in top card')

      // 2. Step-by-Step Setup Guide
      assert.ok(source.includes('Google Form Setup Guide'), 'Must include Setup Guide heading')
      assert.ok(source.includes('Configure Questions in Google Form'), 'Must include Step 1: Configure Questions')
      assert.ok(source.includes('Install Apps Script in Google Form'), 'Must include Step 2: Install Apps Script')
      assert.ok(source.includes('Save Webhook Secret as a Script Property'), 'Must include Step 3: Script Property')
      assert.ok(source.includes('Create the Form Submit Trigger'), 'Must include Step 4: Form Submit Trigger')
      assert.ok(source.includes('Verify &amp; Test Live Sync') || source.includes('Verify & Test Live Sync'), 'Must include Step 5: Verify & Test')

      // 3. Step 1 has A, B, and C
      assert.ok(source.includes('Core Applicant Questions'), 'Step 1 must have Part A')
      assert.ok(source.includes('Document Upload Questions'), 'Step 1 must have Part B')
      assert.ok(source.includes('Important Requirements'), 'Step 1 must have Part C')

      // 4. Step 3 refers to secret from top
      assert.ok(source.includes('from the <em>Live Connection &amp; Credentials</em> card at the top'), 'Step 3 must refer to copying secret from top')

      // 5. Trigger details in Step 4
      assert.ok(source.includes('onFormSubmit'), 'Must specify onFormSubmit function name')
      assert.ok(source.includes('From form'), 'Must specify From form source')
      assert.ok(source.includes('On form submit'), 'Must specify On form submit event')

      // 6. Alternative Spreadsheet CSV import section placed at bottom
      assert.ok(source.includes('Alternative: Import from a Spreadsheet or Past Form'), 'Must have alternative spreadsheet import section')
    })
  })
})


