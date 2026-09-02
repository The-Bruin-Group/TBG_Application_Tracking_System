import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { getAdminOverview } from '../api/overview.ts'
import { summarizeMemberQueue } from '../lib/memberQueue.ts'
import type { Application, Review } from '../types/index.ts'

// =============================================================================
// Simulation & Mock Utilities for Supabase Responses
// =============================================================================

interface MockDbState {
  cycles: any[]
  applications: any[]
  pairwise_comparisons: any[]
  reviews: any[]
  review_scores: any[]
  review_assignments: any[]
  round_categories: any[]
  rpc_pairwise_reviewer_progress?: any[] | Error
  rpc_reviewer_progress?: any[] | Error
}

function createMockSupabase(db: MockDbState) {
  return {
    from(tableName: string) {
      const builder: any = {
        _table: tableName,
        _filters: [] as ((row: any) => boolean)[],
        _selected: null as string | null,

        select(fields: string) {
          builder._selected = fields
          return builder
        },
        eq(col: string, val: any) {
          builder._filters.push((row: any) => row[col] === val)
          return builder
        },
        neq(col: string, val: any) {
          builder._filters.push((row: any) => row[col] !== val)
          return builder
        },
        in(col: string, vals: any[]) {
          builder._filters.push((row: any) => vals.includes(row[col]))
          return builder
        },
        async maybeSingle() {
          const rows = db[tableName as keyof MockDbState] as any[]
          if (!rows) return { data: null, error: null }
          const filtered = rows.filter((r) => builder._filters.every((f: any) => f(r)))
          return { data: filtered.length > 0 ? filtered[0] : null, error: null }
        },
        then(resolve: any, _reject: any) {
          const rows = db[tableName as keyof MockDbState] as any[]
          if (!rows) return resolve({ data: [], error: null })
          const filtered = rows.filter((r) => builder._filters.every((f: any) => f(r)))
          return resolve({ data: filtered, error: null })
        },
      }
      return builder
    },

    async rpc(fnName: string, _params: any) {
      if (fnName === 'pairwise_reviewer_progress') {
        if (db.rpc_pairwise_reviewer_progress instanceof Error) {
          throw db.rpc_pairwise_reviewer_progress
        }
        return { data: db.rpc_pairwise_reviewer_progress ?? [], error: null }
      }
      if (fnName === 'reviewer_progress') {
        if (db.rpc_reviewer_progress instanceof Error) {
          throw db.rpc_reviewer_progress
        }
        return { data: db.rpc_reviewer_progress ?? [], error: null }
      }
      return { data: [], error: null }
    },
  }
}



// =============================================================================
// TEST SUITE: Empirical Adversarial Stress Testing
// =============================================================================

describe('Milestone 2 Stress Testing: Overview & Dashboards', () => {

  describe('Admin Overview: Edge Cases & Query Fallbacks', () => {
    it('handles null / empty cycleId gracefully', async () => {
      const mockSupa = createMockSupabase({
        cycles: [],
        applications: [],
        pairwise_comparisons: [],
        reviews: [],
        review_scores: [],
        review_assignments: [],
        round_categories: [],
      })

      const res = await getAdminOverview('', mockSupa)
      assert.strictEqual(res.applicants, 0)
      assert.strictEqual(res.in_round, 0)
      assert.strictEqual(res.reviewed, 0)
      assert.strictEqual(res.undecided, 0)
      assert.strictEqual(res.attention.length, 0)
      assert.deepStrictEqual(res.stage_counts, {
        application: 0,
        coffee_chat: 0,
        group_showcase: 0,
        decision: 0,
      })
    })

    it('handles non-existent cycle without crashing', async () => {
      const mockSupa = createMockSupabase({
        cycles: [],
        applications: [],
        pairwise_comparisons: [],
        reviews: [],
        review_scores: [],
        review_assignments: [],
        round_categories: [],
      })

      const res = await getAdminOverview('non-existent-uuid', mockSupa)
      assert.strictEqual(res.applicants, 0)
      assert.strictEqual(res.cycle, undefined)
    })

    it('handles cycle with 0 applicants in application stage', async () => {
      const mockSupa = createMockSupabase({
        cycles: [
          {
            id: 'c1',
            name: 'Fall 2026',
            season: 'fall',
            year: 2026,
            is_active: true,
            current_stage: 'application',
          },
        ],
        applications: [],
        pairwise_comparisons: [],
        reviews: [],
        review_scores: [],
        review_assignments: [],
        round_categories: [],
        rpc_pairwise_reviewer_progress: [],
      })

      const res = await getAdminOverview('c1', mockSupa)
      assert.strictEqual(res.applicants, 0)
      assert.strictEqual(res.in_round, 0)
      assert.strictEqual(res.reviewed, 0)
      assert.strictEqual(res.awaiting_review, 0)
      assert.strictEqual(res.undecided, 0)
      assert.strictEqual(res.graders_total, 0)
      assert.strictEqual(res.graders_active, 0)
      assert.strictEqual(res.graders_not_started, 0)
      assert.strictEqual(res.graders_behind, 0)
      assert.strictEqual(res.total_reviews, 0)
      assert.strictEqual(res.drafts, 0)
      assert.strictEqual(res.attention.length, 0)
    })

    it('filters out withdrawn applications from total and stage metrics', async () => {
      const mockSupa = createMockSupabase({
        cycles: [
          {
            id: 'c1',
            name: 'Fall 2026',
            season: 'fall',
            year: 2026,
            is_active: true,
            current_stage: 'application',
          },
        ],
        applications: [
          { id: 'a1', stage: 'application', status: 'in_progress', cycle_id: 'c1' },
          { id: 'a2', stage: 'application', status: 'in_progress', cycle_id: 'c1' },
          { id: 'a3', stage: 'application', status: 'withdrawn', cycle_id: 'c1' },
          { id: 'a4', stage: 'coffee_chat', status: 'withdrawn', cycle_id: 'c1' },
        ],
        pairwise_comparisons: [],
        reviews: [],
        review_scores: [],
        review_assignments: [],
        round_categories: [],
      })

      const res = await getAdminOverview('c1', mockSupa)
      assert.strictEqual(res.applicants, 2, 'Withdrawn apps should not be counted in applicants')
      assert.strictEqual(res.stage_counts.application, 2)
      assert.strictEqual(res.stage_counts.coffee_chat, 0)
      assert.strictEqual(res.in_round, 2)
      assert.strictEqual(res.undecided, 2)
    })

    it('computes Round 1 pairwise metrics, coverage, and blockers', async () => {
      const mockSupa = createMockSupabase({
        cycles: [
          {
            id: 'c1',
            name: 'Fall 2026',
            season: 'fall',
            year: 2026,
            is_active: true,
            current_stage: 'application',
          },
        ],
        applications: [
          { id: 'app1', stage: 'application', status: 'in_progress', cycle_id: 'c1' },
          { id: 'app2', stage: 'application', status: 'in_progress', cycle_id: 'c1' },
          { id: 'app3', stage: 'application', status: 'in_progress', cycle_id: 'c1' },
          { id: 'app4', stage: 'application', status: 'in_progress', cycle_id: 'c1' },
        ],
        pairwise_comparisons: [
          {
            id: 'pw1',
            cycle_id: 'c1',
            application_a_id: 'app1',
            application_b_id: 'app2',
            winner_application_id: 'app1',
            submitted_at: '2026-08-20T10:00:00Z',
            reviewer_id: 'rev1',
          },
          {
            id: 'pw2',
            cycle_id: 'c1',
            application_a_id: 'app1',
            application_b_id: 'app3',
            winner_application_id: 'app3',
            submitted_at: '2026-08-20T10:30:00Z',
            reviewer_id: 'rev1',
          },
          {
            id: 'pw3',
            cycle_id: 'c1',
            application_a_id: 'app2',
            application_b_id: 'app3',
            winner_application_id: null,
            submitted_at: null,
            reviewer_id: 'rev2',
          },
          {
            id: 'pw4',
            cycle_id: 'c1',
            application_a_id: 'app1',
            application_b_id: 'app4',
            winner_application_id: null,
            submitted_at: null,
            reviewer_id: 'rev2',
          },
        ],
        reviews: [],
        review_scores: [],
        review_assignments: [],
        round_categories: [],
        rpc_pairwise_reviewer_progress: [
          { reviewer_id: 'rev1', assigned: 5, submitted: 2, open: 3 },
          { reviewer_id: 'rev2', assigned: 5, submitted: 0, open: 5 },
          { reviewer_id: 'rev3', assigned: 5, submitted: 5, open: 0 },
        ],
      })

      const res = await getAdminOverview('c1', mockSupa)
      assert.strictEqual(res.applicants, 4)
      assert.strictEqual(res.in_round, 4)
      // app1, app2, app3 participated in completed comparisons with a winner. app4 was only in draft pw4
      assert.strictEqual(res.reviewed, 3)
      assert.strictEqual(res.awaiting_review, 1)
      assert.strictEqual(res.drafts, 2)
      assert.strictEqual(res.graders_total, 3)
      assert.strictEqual(res.graders_active, 2) // rev1 and rev3
      assert.strictEqual(res.graders_not_started, 1) // rev2
      assert.strictEqual(res.graders_behind, 2) // rev1 and rev2 have open > 0
      assert.strictEqual(res.total_reviews, 7) // 2 + 0 + 5

      // Check attention items
      const attentionKeys = res.attention.map((a) => a.key)
      assert.ok(attentionKeys.includes('awaiting_first_review'))
      assert.ok(attentionKeys.includes('drafts'))
      assert.ok(attentionKeys.includes('not_started'))
      assert.ok(attentionKeys.includes('behind'))
      assert.ok(attentionKeys.includes('undecided'))

      const draftAttention = res.attention.find((a) => a.key === 'drafts')
      assert.strictEqual(draftAttention?.count, 2)
      assert.strictEqual(draftAttention?.to, '/scoreboard')
    })

    it('falls back gracefully when pairwise_reviewer_progress RPC throws', async () => {
      const mockSupa = createMockSupabase({
        cycles: [
          {
            id: 'c1',
            name: 'Fall 2026',
            season: 'fall',
            year: 2026,
            is_active: true,
            current_stage: 'application',
          },
        ],
        applications: [
          { id: 'app1', stage: 'application', status: 'in_progress', cycle_id: 'c1' },
          { id: 'app2', stage: 'application', status: 'in_progress', cycle_id: 'c1' },
        ],
        pairwise_comparisons: [
          {
            id: 'pw1',
            cycle_id: 'c1',
            application_a_id: 'app1',
            application_b_id: 'app2',
            winner_application_id: 'app1',
            submitted_at: '2026-08-20T10:00:00Z',
            reviewer_id: 'rev1',
          },
        ],
        reviews: [],
        review_scores: [],
        review_assignments: [],
        round_categories: [],
        rpc_pairwise_reviewer_progress: new Error('RPC permission denied or function missing'),
      })

      // Should not throw, should handle fallback smoothly
      const res = await getAdminOverview('c1', mockSupa)
      assert.strictEqual(res.applicants, 2)
      assert.strictEqual(res.in_round, 2)
      assert.strictEqual(res.reviewed, 2)
      assert.strictEqual(res.awaiting_review, 0)
      assert.strictEqual(res.graders_total, 0) // RPC failed
      assert.strictEqual(res.total_reviews, 0)
    })

    it('computes interview stages rubric coverage, unassigned candidates, and delinquent graders', async () => {
      const mockSupa = createMockSupabase({
        cycles: [
          {
            id: 'c1',
            name: 'Fall 2026',
            season: 'fall',
            year: 2026,
            is_active: true,
            current_stage: 'coffee_chat',
          },
        ],
        applications: [
          { id: 'app1', stage: 'coffee_chat', status: 'in_progress', cycle_id: 'c1' },
          { id: 'app2', stage: 'coffee_chat', status: 'in_progress', cycle_id: 'c1' },
          { id: 'app3', stage: 'coffee_chat', status: 'in_progress', cycle_id: 'c1' },
          { id: 'app4', stage: 'coffee_chat', status: 'in_progress', cycle_id: 'c1' },
        ],
        pairwise_comparisons: [],
        reviews: [
          {
            id: 'r1',
            application_id: 'app1',
            reviewer_id: 'rev1',
            stage: 'coffee_chat',
            scores: { fit: 5, communication: 4 },
            submitted_at: '2026-08-20T11:00:00Z',
          },
          {
            id: 'r2',
            application_id: 'app2',
            reviewer_id: 'rev2',
            stage: 'coffee_chat',
            scores: { fit: 3, communication: null },
            submitted_at: null, // Draft
          },
        ],
        review_scores: [
          {
            review_id: 'r1',
            application_id: 'app1',
            reviewer_id: 'rev1',
            stage: 'coffee_chat',
            overall_score: 4.5,
            is_complete: true,
            submitted_at: '2026-08-20T11:00:00Z',
          },
        ],
        review_assignments: [
          { application_id: 'app1', reviewer_id: 'rev1', stage: 'coffee_chat' },
          { application_id: 'app2', reviewer_id: 'rev2', stage: 'coffee_chat' },
          { application_id: 'app3', reviewer_id: 'rev3', stage: 'coffee_chat' },
          // app4 is unassigned
        ],
        round_categories: [],
        rpc_reviewer_progress: [
          { reviewer_id: 'rev1', assigned: 1, complete: 1, in_progress: 0, not_started: 0 },
          { reviewer_id: 'rev2', assigned: 1, complete: 0, in_progress: 1, not_started: 0 },
          { reviewer_id: 'rev3', assigned: 1, complete: 0, in_progress: 0, not_started: 1 },
        ],
      })

      const res = await getAdminOverview('c1', mockSupa)
      assert.strictEqual(res.applicants, 4)
      assert.strictEqual(res.in_round, 4)
      assert.strictEqual(res.reviewed, 1) // app1
      assert.strictEqual(res.awaiting_review, 3) // app2, app3, app4
      assert.strictEqual(res.drafts, 1) // r2
      assert.strictEqual(res.graders_total, 3)
      assert.strictEqual(res.graders_not_started, 2) // rev2 and rev3 have complete === 0
      assert.strictEqual(res.graders_behind, 2) // rev2, rev3
      assert.strictEqual(res.total_reviews, 1)

      // Check attention item for unassigned candidate app4
      const unassignedItem = res.attention.find((a) => a.key === 'unassigned')
      assert.ok(unassignedItem, 'Should have unassigned candidates attention item')
      assert.strictEqual(unassignedItem.count, 1)
      assert.strictEqual(unassignedItem.action_url, '/applicants')
    })

    it('handles decision stage with deliberation mode', async () => {
      const mockSupa = createMockSupabase({
        cycles: [
          {
            id: 'c1',
            name: 'Fall 2026',
            season: 'fall',
            year: 2026,
            is_active: true,
            current_stage: 'decision',
          },
        ],
        applications: [
          { id: 'app1', stage: 'decision', status: 'in_progress', cycle_id: 'c1' },
          { id: 'app2', stage: 'decision', status: 'in_progress', cycle_id: 'c1' },
        ],
        pairwise_comparisons: [],
        reviews: [],
        review_scores: [],
        review_assignments: [],
        round_categories: [],
      })

      const res = await getAdminOverview('c1', mockSupa)
      assert.strictEqual(res.applicants, 2)
      assert.strictEqual(res.in_round, 2)
      assert.strictEqual(res.reviewed, 2, 'Decision stage sets reviewed to in_round')
      assert.strictEqual(res.awaiting_review, 0)
      assert.strictEqual(res.drafts, 0)
    })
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

    it('handles unexpected applicant stage strings gracefully without crash', async () => {
      const mockSupa = createMockSupabase({
        cycles: [
          {
            id: 'c1',
            name: 'Fall 2026',
            season: 'fall',
            year: 2026,
            is_active: true,
            current_stage: 'application',
          },
        ],
        applications: [
          { id: 'app1', stage: 'custom_unknown_stage', status: 'in_progress', cycle_id: 'c1' },
          { id: 'app2', stage: 'application', status: 'in_progress', cycle_id: 'c1' },
        ],
        pairwise_comparisons: [],
        reviews: [],
        review_scores: [],
        review_assignments: [],
        round_categories: [],
      })

      const res = await getAdminOverview('c1', mockSupa)
      assert.strictEqual(res.applicants, 2)
      assert.strictEqual(res.in_round, 1) // only app2 matches current_stage 'application'
      assert.strictEqual(res.stage_counts.application, 1)
      assert.strictEqual(res.stage_counts.coffee_chat, 0)
    })

    it('handles accepted and rejected applicants properly in in_round and undecided metrics', async () => {
      const mockSupa = createMockSupabase({
        cycles: [
          {
            id: 'c1',
            name: 'Fall 2026',
            season: 'fall',
            year: 2026,
            is_active: true,
            current_stage: 'final_round',
          },
        ],
        // Final Round is a cycle phase, but candidates never sit at a
        // `final_round` cohort -- they stay at the `group_showcase` gate through
        // both interview events. in_round must still find them.
        applications: [
          { id: 'app1', stage: 'group_showcase', status: 'in_progress', cycle_id: 'c1' },
          { id: 'app2', stage: 'group_showcase', status: 'accepted', cycle_id: 'c1' },
          { id: 'app3', stage: 'group_showcase', status: 'rejected', cycle_id: 'c1' },
          { id: 'app4', stage: 'group_showcase', status: 'advanced', cycle_id: 'c1' },
        ],
        pairwise_comparisons: [],
        reviews: [],
        review_scores: [],
        review_assignments: [],
        round_categories: [],
      })

      const res = await getAdminOverview('c1', mockSupa)
      assert.strictEqual(res.applicants, 4)
      // in_round filters out 'accepted' and 'rejected', keeping 'in_progress' and 'advanced'
      assert.strictEqual(res.in_round, 2)
      // undecided filters out 'accepted' and 'rejected'
      assert.strictEqual(res.undecided, 2)
    })

    it('requires both submitted_at and winner_application_id for pairwise comparisons to count as evaluated', async () => {
      const mockSupa = createMockSupabase({
        cycles: [
          {
            id: 'c1',
            name: 'Fall 2026',
            season: 'fall',
            year: 2026,
            is_active: true,
            current_stage: 'application',
          },
        ],
        applications: [
          { id: 'app1', stage: 'application', status: 'in_progress', cycle_id: 'c1' },
          { id: 'app2', stage: 'application', status: 'in_progress', cycle_id: 'c1' },
        ],
        pairwise_comparisons: [
          {
            id: 'pw1',
            cycle_id: 'c1',
            application_a_id: 'app1',
            application_b_id: 'app2',
            winner_application_id: 'app1',
            submitted_at: null, // Winner selected but unsubmitted (draft)
            reviewer_id: 'rev1',
          },
        ],
        reviews: [],
        review_scores: [],
        review_assignments: [],
        round_categories: [],
      })

      const res = await getAdminOverview('c1', mockSupa)
      assert.strictEqual(res.in_round, 2)
      assert.strictEqual(res.reviewed, 0, 'Unsubmitted comparison must not count as evaluated')
      assert.strictEqual(res.awaiting_review, 2)
      assert.strictEqual(res.drafts, 1)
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
