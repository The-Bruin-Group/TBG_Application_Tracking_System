import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { computeAdminOverview } from '../data/overview'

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
  /** A table whose reads fail. */
  failing?: string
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
        order(_col: string) {
          return builder
        },
        range(from: number, to: number) {
          builder._range = [from, to]
          return builder
        },
        async maybeSingle() {
          const rows = db[tableName as keyof MockDbState] as any[]
          if (!rows) return { data: null, error: null }
          const filtered = rows.filter((r) => builder._filters.every((f: any) => f(r)))
          return { data: filtered.length > 0 ? filtered[0] : null, error: null }
        },
        then(resolve: any, _reject: any) {
          if (db.failing === tableName) return resolve({ data: null, error: { message: 'timed out' } })
          const rows = db[tableName as keyof MockDbState] as any[]
          if (!rows) return resolve({ data: [], error: null })
          const filtered = rows.filter((r) => builder._filters.every((f: any) => f(r)))
          const page = builder._range ? filtered.slice(builder._range[0], builder._range[1] + 1) : filtered.slice(0, 1000) // PostgREST's own cap
          return resolve({ data: page, error: null })
        },
      }
      return builder
    },

    async rpc(fnName: string, _params: any) {
      if (fnName === 'pairwise_reviewer_progress') {
        if (db.rpc_pairwise_reviewer_progress instanceof Error) {
          return { data: null, error: db.rpc_pairwise_reviewer_progress }
        }
        return { data: db.rpc_pairwise_reviewer_progress ?? [], error: null }
      }
      return { data: [], error: null }
    },
  }
}


describe('computeAdminOverview', () => {

  describe('empty cycles, paging and round metrics', () => {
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

      const res = await computeAdminOverview('', mockSupa as any)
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

      const res = await computeAdminOverview('non-existent-uuid', mockSupa as any)
      assert.strictEqual(res.applicants, 0)
      assert.strictEqual(res.cycle, undefined)
    })

    it('reads every comparison, not just the first 1,000 — the old unpaged read stopped there', async () => {
      const app = (id: string) => ({ id, cycle_id: 'c1', stage: 'application', status: 'in_progress', pool: 'freshman' })
      const open = Array.from({ length: 1200 }, (_, i) => ({
        id: `p${String(i).padStart(5, '0')}`,
        cycle_id: 'c1',
        application_a_id: 'a1',
        application_b_id: 'a2',
        winner_application_id: null,
        submitted_at: null,
        reviewer_id: 'r1',
      }))
      // The one judged comparison — and the only mention of a3 — is row 1,201.
      const judged = {
        id: 'p99999',
        cycle_id: 'c1',
        application_a_id: 'a3',
        application_b_id: 'a1',
        winner_application_id: 'a3',
        submitted_at: '2026-09-10T00:00:00Z',
        reviewer_id: 'r1',
      }
      const mockSupa = createMockSupabase({
        cycles: [{ id: 'c1', name: 'Fall 2026', current_stage: 'application' }],
        applications: [app('a1'), app('a2'), app('a3')],
        pairwise_comparisons: [...open, judged],
        reviews: [],
        review_scores: [],
        review_assignments: [],
        round_categories: [],
        rpc_pairwise_reviewer_progress: [],
      })

      const res = await computeAdminOverview('c1', mockSupa as any)
      assert.strictEqual(res.drafts, 1200)
      assert.strictEqual(res.reviewed, 2, 'a3 and a1 were judged in the last row')
      assert.strictEqual(res.awaiting_review, 1)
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

      const res = await computeAdminOverview('c1', mockSupa as any)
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

      const res = await computeAdminOverview('c1', mockSupa as any)
      assert.strictEqual(res.applicants, 2, 'Withdrawn apps should not be counted in applicants')
      assert.strictEqual(res.stage_counts.application, 2)
      assert.strictEqual(res.stage_counts.coffee_chat, 0)
      assert.strictEqual(res.in_round, 2)
      assert.strictEqual(res.undecided, 2)
    })

    it('counts everyone who reached a stage, including those rejected there or later', async () => {
      const app = (id: string, stage: string, status: string) => ({ id, stage, status, cycle_id: 'c1' })
      const mockSupa = createMockSupabase({
        cycles: [{ id: 'c1', name: 'Fall 2026', season: 'fall', year: 2026, is_active: true, current_stage: 'decision' }],
        applications: [
          app('a1', 'application', 'rejected'),
          app('a2', 'application', 'rejected'),
          app('a3', 'coffee_chat', 'rejected'),
          app('a4', 'decision', 'accepted'),
          app('a5', 'decision', 'rejected'),
          app('a6', 'decision', 'withdrawn'),
        ],
        pairwise_comparisons: [],
        reviews: [],
        review_scores: [],
        review_assignments: [],
        round_categories: [],
      })

      const res = await computeAdminOverview('c1', mockSupa as any)
      assert.deepStrictEqual(res.stage_counts, { application: 2, coffee_chat: 1, group_showcase: 0, decision: 2 })
      assert.deepStrictEqual(res.reached_counts, { application: 5, coffee_chat: 3, group_showcase: 2, decision: 2 })
    })

    it('counts only this round\'s decisions, and everyone past it as advanced', async () => {
      const app = (id: string, stage: string, status: string) => ({ id, stage, status, cycle_id: 'c1' })
      const mockSupa = createMockSupabase({
        cycles: [{ id: 'c1', name: 'Fall 2026', season: 'fall', year: 2026, is_active: true, current_stage: 'coffee_chat' }],
        applications: [
          app('a1', 'application', 'rejected'),
          app('a2', 'coffee_chat', 'rejected'),
          app('a3', 'coffee_chat', 'in_progress'),
          app('a4', 'group_showcase', 'in_progress'),
        ],
        pairwise_comparisons: [],
        reviews: [],
        review_scores: [],
        review_assignments: [],
        round_categories: [],
      })

      const res = await computeAdminOverview('c1', mockSupa as any)
      assert.deepStrictEqual(res.decisions, { advanced: 1, rejected: 1, pending: 1 })
      const undecided = res.attention.find((item) => item.key === 'undecided')
      assert.strictEqual(undecided?.count, 1, 'not the one who already moved on')
    })

    // The database moves everyone decided in the showcase to 'decision', and leaves the undecided.
    for (const [current_stage, late] of [['group_showcase', { advanced: 2, rejected: 1, pending: 1 }], ['decision', { advanced: 1, rejected: 1, pending: 2 }]] as const) {
      it(`counts the showcase's decisions in ${current_stage}`, async () => {
        const app = (id: string, stage: string, status: string) => ({ id, stage, status, cycle_id: 'c1' })
        const res = await computeAdminOverview('c1', createMockSupabase({
          cycles: [{ id: 'c1', name: 'Fall 2026', season: 'fall', year: 2026, is_active: true, current_stage }],
          applications: [
            app('cut-earlier', 'coffee_chat', 'rejected'),
            app('rejected', 'decision', 'rejected'),
            app('accepted', 'decision', 'accepted'),
            app('moved-on', 'decision', 'in_progress'),
            app('undecided', 'group_showcase', 'in_progress'),
          ],
          pairwise_comparisons: [],
          reviews: [],
          review_scores: [],
          review_assignments: [],
          round_categories: [],
        }) as any)
        assert.deepStrictEqual(res.decisions, late)
        assert.strictEqual(res.attention.find((item) => item.key === 'undecided')?.count, late.pending)
      })
    }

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

      const res = await computeAdminOverview('c1', mockSupa as any)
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
      assert.ok(!attentionKeys.includes('behind'), 'comparisons left already says it')
      assert.ok(attentionKeys.includes('undecided'))

      const draftAttention = res.attention.find((a) => a.key === 'drafts')
      assert.strictEqual(draftAttention?.count, 2)
      assert.strictEqual(draftAttention?.to, '/scoreboard')
    })

    it('fails, rather than counting no graders, when their progress can’t be read', async () => {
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

      await assert.rejects(computeAdminOverview('c1', mockSupa as any), /grader progress/)
    })

    describe('a large interview round', () => {
      const round = (failing?: string) => {
        const applications = Array.from({ length: 1200 }, (_, i) => ({
          id: `app${i}`, stage: 'coffee_chat', status: 'in_progress', cycle_id: 'c1',
        }))
        const rows = applications.map((a, i) => ({
          id: `r${i}`, application_id: a.id, reviewer_id: 'rev1', stage: 'coffee_chat',
          is_complete: true, submitted_at: '2026-10-20T10:00:00Z',
        }))
        return createMockSupabase({
          cycles: [{ id: 'c1', name: 'Fall 2026', season: 'fall', year: 2026, is_active: true, current_stage: 'coffee_chat' }],
          applications, reviews: rows, review_scores: rows, review_assignments: rows,
          pairwise_comparisons: [], round_categories: [], failing,
        })
      }

      it('counts past 1,000 rows', async () => {
        const res = await computeAdminOverview('c1', round() as any)
        assert.equal(res.applicants, 1200)
        assert.equal(res.reviewed, 1200)
        assert.equal(res.total_reviews, 1200)
        assert.equal(res.awaiting_review, 0)
      })

      for (const table of ['applications', 'reviews', 'review_scores', 'review_assignments']) {
        it(`fails when ${table} can’t be read`, async () => {
          await assert.rejects(computeAdminOverview('c1', round(table) as any), /timed out/)
        })
      }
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
      })

      const res = await computeAdminOverview('c1', mockSupa as any)
      assert.strictEqual(res.applicants, 4)
      assert.strictEqual(res.in_round, 4)
      assert.strictEqual(res.reviewed, 1) // app1
      assert.strictEqual(res.awaiting_review, 3) // app2, app3, app4
      assert.strictEqual(res.drafts, 1) // r2
      // Grader counts are resume-round only: nothing past it hands out work
      // that can be counted per grader.
      assert.strictEqual(res.graders_total, 0)
      assert.strictEqual(res.graders_not_started, 0)
      assert.strictEqual(res.graders_behind, 0)
      assert.deepStrictEqual(res.reviewer_breakdown, [])
      assert.strictEqual(res.total_reviews, 1) // r1, counted from review_scores
      assert.ok(
        res.attention.every((a) => a.to !== '/scoreboard'),
        'no attention item may link to Grader Progress past the resume round',
      )
      assert.strictEqual(res.attention.find((a) => a.key === 'drafts'), undefined)

      // Check attention item for unassigned candidate app4
      const unassignedItem = res.attention.find((a) => a.key === 'unassigned')
      assert.ok(unassignedItem, 'Should have unassigned candidates attention item')
      assert.strictEqual(unassignedItem.count, 1)
      assert.strictEqual(unassignedItem.action_url, '/applicants?show=unassigned')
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

      const res = await computeAdminOverview('c1', mockSupa as any)
      assert.strictEqual(res.applicants, 2)
      assert.strictEqual(res.in_round, 2)
      assert.strictEqual(res.reviewed, 2, 'Decision stage sets reviewed to in_round')
      assert.strictEqual(res.awaiting_review, 0)
      assert.strictEqual(res.drafts, 0)
    })
  })

  describe('which applicants and comparisons count', () => {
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

      const res = await computeAdminOverview('c1', mockSupa as any)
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
            current_stage: 'group_showcase',
          },
        ],
        applications: [
          { id: 'app1', stage: 'group_showcase', status: 'in_progress', cycle_id: 'c1' },
          { id: 'app2', stage: 'group_showcase', status: 'accepted', cycle_id: 'c1' },
          { id: 'app3', stage: 'group_showcase', status: 'rejected', cycle_id: 'c1' },
          { id: 'app4', stage: 'group_showcase', status: 'in_progress', cycle_id: 'c1' },
        ],
        pairwise_comparisons: [],
        reviews: [],
        review_scores: [],
        review_assignments: [],
        round_categories: [],
      })

      const res = await computeAdminOverview('c1', mockSupa as any)
      assert.strictEqual(res.applicants, 4)
      // in_round filters out 'accepted' and 'rejected', keeping the two 'in_progress'
      assert.strictEqual(res.in_round, 2)
      // undecided filters out 'accepted' and 'rejected'
      assert.strictEqual(res.undecided, 2)
    })

    it('counts a showcase and final round candidate as reviewed once both parts are', async () => {
      const done = (application_id: string, stage: string) => ({
        application_id, stage, is_complete: true, submitted_at: '2027-01-01T00:00:00Z',
      })
      const res = await computeAdminOverview('c1', createMockSupabase({
        cycles: [{ id: 'c1', name: 'Fall 2026', season: 'fall', year: 2026, is_active: true, current_stage: 'group_showcase' }],
        applications: ['both', 'showcase', 'interview'].map((id) => ({
          id, stage: 'group_showcase', status: 'in_progress', cycle_id: 'c1',
        })),
        pairwise_comparisons: [],
        reviews: [],
        review_scores: [
          done('both', 'group_showcase'), done('both', 'final_round'),
          done('showcase', 'group_showcase'), done('interview', 'final_round'),
        ],
        review_assignments: ['both', 'showcase'].map((application_id) => ({
          application_id, reviewer_id: 'r', stage: 'group_showcase',
        })),
        round_categories: [],
      }) as any)
      assert.deepEqual([res.reviewed, res.awaiting_review, res.total_reviews], [1, 2, 4])
      // Two of them have one review already.
      assert.equal(res.attention.find((a) => a.key === 'awaiting_first_review')?.title, '2 people not fully reviewed')
      // Interviews hand out no assignments, so only the showcase's count.
      assert.equal(res.attention.find((a) => a.key === 'unassigned')?.count, 1)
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

      const res = await computeAdminOverview('c1', mockSupa as any)
      assert.strictEqual(res.in_round, 2)
      assert.strictEqual(res.reviewed, 0, 'Unsubmitted comparison must not count as evaluated')
      assert.strictEqual(res.awaiting_review, 2)
      assert.strictEqual(res.drafts, 1)
    })
  })
})
