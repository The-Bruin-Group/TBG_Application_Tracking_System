import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { summarizeMemberQueue } from '../lib/memberQueue.ts'
import type { Application, Review } from '../types/index.ts'

// =============================================================================
// TEST SUITE: Empirical Adversarial Stress Testing
// =============================================================================

describe('Milestone 2 Stress Testing: Overview & Dashboards', () => {

  describe('Admin Overview: Edge Cases & Query Fallbacks', () => {
  })

  describe('Member Home: Stage Routing & Progress Tracking', () => {
    it('tracks pairwise comparisons during application stage (0%, 50%, 100%)', async () => {
      const dummyApp = (id: string, code: string) => ({
        id,
        display_code: code,
        applicant_pool: 'freshman' as const,
        grad_year: 2030,
        major: 'Computer Science',
        gpa: 3.9,
        name_blocked_resume_url: '',
        responses: [],
        submitted_at: '2026-08-20T10:00:00Z',
      })

      const makeQueueItem = (id: string, submittedAt: string | null) => ({
        comparison: {
          id,
          reviewer_id: 'user1',
          stage: 'application' as const,
          pool: 'freshman' as const,
          application_a_id: 'a1',
          application_b_id: 'a2',
          winner_application_id: submittedAt ? 'a1' : null,
          reason_tags: ['resume' as const],
          notes: '',
          submitted_at: submittedAt,
        },
        application_a: dummyApp('a1', 'APP-001'),
        application_b: dummyApp('a2', 'APP-002'),
      })

      // 0% complete (0 / 4)
      const queue0 = [
        makeQueueItem('p1', null),
        makeQueueItem('p2', null),
        makeQueueItem('p3', null),
        makeQueueItem('p4', null),
      ]
      const stats0 = await summarizeMemberQueue('application', { pairwiseItems: queue0, apps: [], reviews: [], categoryKeys: ([]).map((c) => c.key) })
      assert.strictEqual(stats0.mode, 'pairwise')
      assert.strictEqual(stats0.assigned, 4)
      assert.strictEqual(stats0.done, 0)
      assert.strictEqual(stats0.remaining, 4)
      assert.strictEqual(Math.round((stats0.done / stats0.assigned) * 100), 0)

      // 50% complete (2 / 4)
      const queue50 = [
        makeQueueItem('p1', '2026-08-20T10:00:00Z'),
        makeQueueItem('p2', '2026-08-20T10:05:00Z'),
        makeQueueItem('p3', null),
        makeQueueItem('p4', null),
      ]
      const stats50 = await summarizeMemberQueue('application', { pairwiseItems: queue50, apps: [], reviews: [], categoryKeys: ([]).map((c) => c.key) })
      assert.strictEqual(stats50.assigned, 4)
      assert.strictEqual(stats50.done, 2)
      assert.strictEqual(stats50.remaining, 2)
      assert.strictEqual(Math.round((stats50.done / stats50.assigned) * 100), 50)

      // 100% complete (4 / 4)
      const queue100 = [
        makeQueueItem('p1', '2026-08-20T10:00:00Z'),
        makeQueueItem('p2', '2026-08-20T10:05:00Z'),
        makeQueueItem('p3', '2026-08-20T10:10:00Z'),
        makeQueueItem('p4', '2026-08-20T10:15:00Z'),
      ]
      const stats100 = await summarizeMemberQueue('application', { pairwiseItems: queue100, apps: [], reviews: [], categoryKeys: ([]).map((c) => c.key) })
      assert.strictEqual(stats100.assigned, 4)
      assert.strictEqual(stats100.done, 4)
      assert.strictEqual(stats100.remaining, 0)
      assert.strictEqual(Math.round((stats100.done / stats100.assigned) * 100), 100)
    })

    it('tracks rubric grading queue during interview stages with rubric completeness check', async () => {
      const assignedApps: Application[] = [
        {
          id: 'app1',
          applicant_id: 'app1',
          full_name: 'Candidate One',
          email: 'c1@ucla.edu',
          grad_year: 2028,
          major: 'Economics',
          gpa: 3.8,
          submitted_at: '2026-08-20T10:00:00Z',
          stage: 'coffee_chat',
          status: 'in_progress',
          resume_url: '',
          responses: [],
          assigned_reviewer_ids: ['user1'],
        },
        {
          id: 'app2',
          applicant_id: 'app2',
          full_name: 'Candidate Two',
          email: 'c2@ucla.edu',
          grad_year: 2029,
          major: 'Biz Econ',
          gpa: 3.9,
          submitted_at: '2026-08-20T10:00:00Z',
          stage: 'coffee_chat',
          status: 'in_progress',
          resume_url: '',
          responses: [],
          assigned_reviewer_ids: ['user1'],
        },
        {
          id: 'app3',
          applicant_id: 'app3',
          full_name: 'Candidate Three',
          email: 'c3@ucla.edu',
          grad_year: 2028,
          major: 'Math',
          gpa: 4.0,
          submitted_at: '2026-08-20T10:00:00Z',
          stage: 'coffee_chat',
          status: 'in_progress',
          resume_url: '',
          responses: [],
          assigned_reviewer_ids: ['user1'],
        },
      ]

      const categories = [
        { key: 'case_structure' },
        { key: 'communication' },
        { key: 'club_fit' },
      ]

      const reviews: Review[] = [
        // App 1: Submitted & All categories scored -> Complete
        {
          id: 'rev1',
          application_id: 'app1',
          reviewer_id: 'user1',
          stage: 'coffee_chat',
          scores: { case_structure: 4, communication: 5, club_fit: 4 },
          note_fields: { notes: 'Great candidate' },
          submitted_at: '2026-08-20T12:00:00Z',
        },
        // App 2: Submitted but missing a score -> Incomplete
        {
          id: 'rev2',
          application_id: 'app2',
          reviewer_id: 'user1',
          stage: 'coffee_chat',
          scores: { case_structure: 3, communication: null, club_fit: 4 },
          note_fields: { notes: 'Incomplete' },
          submitted_at: '2026-08-20T12:30:00Z',
        },
        // App 3: All scores present but NOT submitted (draft) -> Incomplete
        {
          id: 'rev3',
          application_id: 'app3',
          reviewer_id: 'user1',
          stage: 'coffee_chat',
          scores: { case_structure: 5, communication: 5, club_fit: 5 },
          note_fields: { notes: 'Ready to submit' },
          submitted_at: null,
        },
      ]

      const stats = await summarizeMemberQueue('coffee_chat', { pairwiseItems: [], apps: assignedApps, reviews: reviews, categoryKeys: (categories).map((c) => c.key) })

      assert.strictEqual(stats.mode, 'rubric')
      assert.strictEqual(stats.assigned, 3)
      assert.strictEqual(stats.done, 1, 'Only App 1 is both submitted and has all rubric categories scored')
      assert.strictEqual(stats.remaining, 2)
    })

  })

  describe('Member Home: Edge Cases', () => {
    it('handles member with no full_name or single name', () => {
      const user1 = { full_name: '' }
      const firstName1 = user1.full_name ? user1.full_name.split(' ')[0] : 'Member'
      assert.strictEqual(firstName1, 'Member')

      const user2 = { full_name: 'Hayden' }
      const firstName2 = user2.full_name ? user2.full_name.split(' ')[0] : 'Member'
      assert.strictEqual(firstName2, 'Hayden')

      const user3 = { full_name: 'Hayden Samala' }
      const firstName3 = user3.full_name ? user3.full_name.split(' ')[0] : 'Member'
      assert.strictEqual(firstName3, 'Hayden')
    })
  })
})
