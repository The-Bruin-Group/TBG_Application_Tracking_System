import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { AdminOverview, OverviewAttentionItem } from '../api/overview.ts'
import type { Application, Cycle, PairwiseComparisonQueueItem, Review, Stage } from '../types/index.ts'
import { isComplete, STAGE_LABELS } from '../types/index.ts'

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

/**
 * Pure simulation of getAdminOverview business logic using supplied mock Supabase client.
 */
async function simulateGetAdminOverview(mockSupa: any, cycleId: string): Promise<AdminOverview> {
  if (!cycleId) {
    return createEmptyOverview()
  }

  // 1. Query cycle details
  const { data: cycleData, error: cycleErr } = await mockSupa
    .from('cycles')
    .select('*')
    .eq('id', cycleId)
    .maybeSingle()

  if (cycleErr) {
    throw new Error(`Failed to load cycle overview: ${cycleErr.message}`)
  }

  if (!cycleData) {
    return createEmptyOverview()
  }

  const cycle: Cycle = cycleData as Cycle
  const currentStage = cycle.current_stage as Stage
  // Group Showcase and Final Round share one cohort; map the current phase onto
  // the cohort position before comparing against a candidate's stage.
  const currentCohort: Stage =
    currentStage === 'final_round' ? 'group_showcase' : currentStage

  // 2. Query applications in cycle
  const { data: appRows, error: appErr } = await mockSupa
    .from('applications')
    .select('id, stage, status, pool, applicant_id')
    .eq('cycle_id', cycleId)

  if (appErr) {
    throw new Error(`Failed to load applications for overview: ${appErr.message}`)
  }

  const allApps = appRows ?? []
  const activeApps = allApps.filter((a: any) => a.status !== 'withdrawn')
  const applicants = activeApps.length

  const stage_counts: Record<string, number> = {
    application: 0,
    coffee_chat: 0,
    group_showcase: 0,
    decision: 0,
  }

  for (const app of activeApps) {
    if (app.stage && stage_counts[app.stage] !== undefined) {
      stage_counts[app.stage] += 1
    }
  }

  const inRoundApps = activeApps.filter(
    (a: any) =>
      a.stage === currentCohort &&
      a.status !== 'accepted' &&
      a.status !== 'rejected',
  )
  const in_round = inRoundApps.length

  const undecidedApps = activeApps.filter(
    (a: any) => a.status !== 'accepted' && a.status !== 'rejected',
  )
  const undecided = undecidedApps.length
  const inRoundIds = inRoundApps.map((a: any) => a.id)

  let graders_total = 0
  let graders_active = 0
  let graders_not_started = 0
  let graders_behind = 0
  let total_reviews = 0
  let drafts = 0
  let reviewed = 0
  let awaiting_review = 0
  let unassignedCount = 0

  if (currentStage === 'application') {
    try {
      const { data: pwProg, error: pwErr } = await mockSupa.rpc(
        'pairwise_reviewer_progress',
        { p_cycle: cycleId },
      )
      if (!pwErr && pwProg) {
        graders_total = pwProg.length
        graders_active = pwProg.filter((p: any) => (p.submitted || 0) > 0).length
        graders_not_started = pwProg.filter(
          (p: any) => (p.assigned || 0) > 0 && (p.submitted || 0) === 0,
        ).length
        graders_behind = pwProg.filter((p: any) => (p.open || 0) > 0).length
        total_reviews = pwProg.reduce(
          (acc: number, p: any) => acc + (p.submitted || 0),
          0,
        )
      }
    } catch {
      // Graceful RPC fallback
    }

    const { data: pwComparisons } = await mockSupa
      .from('pairwise_comparisons')
      .select('id, application_a_id, application_b_id, winner_application_id, submitted_at, reviewer_id')
      .eq('cycle_id', cycleId)

    const comparisons = pwComparisons ?? []
    drafts = comparisons.filter((c: any) => c.submitted_at === null).length

    const evaluatedAppIds = new Set<string>()
    const assignedAppIds = new Set<string>()

    for (const c of comparisons) {
      assignedAppIds.add(c.application_a_id)
      assignedAppIds.add(c.application_b_id)
      if (c.submitted_at !== null && c.winner_application_id !== null) {
        evaluatedAppIds.add(c.application_a_id)
        evaluatedAppIds.add(c.application_b_id)
      }
    }

    reviewed = inRoundApps.filter((a: any) => evaluatedAppIds.has(a.id)).length
    awaiting_review = Math.max(0, in_round - reviewed)
    unassignedCount = inRoundApps.filter((a: any) => !assignedAppIds.has(a.id)).length
  } else if (
    currentStage === 'coffee_chat' ||
    currentStage === 'group_showcase' ||
    currentStage === 'final_round'
  ) {
    try {
      const { data: revProg, error: revErr } = await mockSupa.rpc(
        'reviewer_progress',
        { p_cycle: cycleId },
      )
      if (!revErr && revProg) {
        graders_total = revProg.length
        graders_active = revProg.filter((p: any) => (p.complete || 0) > 0).length
        graders_not_started = revProg.filter(
          (p: any) => (p.assigned || 0) > 0 && (p.complete || 0) === 0,
        ).length
        graders_behind = revProg.filter(
          (p: any) => ((p.in_progress || 0) + (p.not_started || 0)) > 0,
        ).length
        total_reviews = revProg.reduce(
          (acc: number, p: any) => acc + (p.complete || 0),
          0,
        )
      }
    } catch {
      // Graceful RPC fallback
    }

    let reviews: any[] = []
    let reviewScores: any[] = []
    let assignments: any[] = []

    if (inRoundIds.length > 0) {
      const [resReviews, resScores, resAssignments] = await Promise.all([
        mockSupa
          .from('reviews')
          .select('*')
          .eq('stage', currentStage)
          .in('application_id', inRoundIds),
        mockSupa
          .from('review_scores')
          .select('*')
          .eq('stage', currentStage)
          .in('application_id', inRoundIds),
        mockSupa
          .from('review_assignments')
          .select('*')
          .eq('stage', currentStage)
          .in('application_id', inRoundIds),
      ])

      reviews = resReviews.data ?? []
      reviewScores = resScores.data ?? []
      assignments = resAssignments.data ?? []
    }

    drafts = reviews.filter((r: any) => r.submitted_at === null).length
    const completedAppIds = new Set<string>()

    for (const s of reviewScores) {
      if (s.is_complete && s.submitted_at !== null) {
        completedAppIds.add(s.application_id)
      }
    }
    for (const r of reviews) {
      if (r.submitted_at !== null) {
        completedAppIds.add(r.application_id)
      }
    }

    const assignedAppIds = new Set<string>(assignments.map((a: any) => a.application_id))
    reviewed = inRoundApps.filter((a: any) => completedAppIds.has(a.id)).length
    awaiting_review = Math.max(0, in_round - reviewed)
    unassignedCount = inRoundApps.filter((a: any) => !assignedAppIds.has(a.id)).length
  } else {
    // Decision round
    reviewed = in_round
    awaiting_review = 0
    drafts = 0
    unassignedCount = 0
  }

  // Construct Attention Items
  const attention: OverviewAttentionItem[] = []

  if (unassignedCount > 0) {
    attention.push({
      id: 'unassigned-applicants',
      key: 'unassigned',
      type: 'unassigned',
      title: 'Unassigned Candidates',
      description: `${unassignedCount} candidate${unassignedCount === 1 ? '' : 's'} in ${STAGE_LABELS[currentStage]} lack reviewer assignments.`,
      detail: 'Assign team members to review these candidates.',
      count: unassignedCount,
      severity: 'warning',
      tone: 'warn',
      action_label: currentStage === 'application' ? 'Pairwise Queue' : 'Assign Reviewers',
      action_url: currentStage === 'application' ? '/compare' : '/applicants',
      to: currentStage === 'application' ? '/compare' : '/applicants',
    })
  }

  if (awaiting_review > 0) {
    attention.push({
      id: 'awaiting-review',
      key: 'awaiting_first_review',
      type: 'stale_review',
      title: 'Awaiting Reviews',
      description: `${awaiting_review} candidate${awaiting_review === 1 ? '' : 's'} in ${STAGE_LABELS[currentStage]} need review completion.`,
      detail: 'Pending evaluation before decisions can be finalized.',
      count: awaiting_review,
      severity: awaiting_review > 0 ? 'warning' : 'info',
      tone: awaiting_review > 0 ? 'warn' : 'ok',
      action_label: currentStage === 'application' ? 'Pairwise Queue' : 'Grading Screen',
      action_url: currentStage === 'application' ? '/compare' : '/grade',
      to: currentStage === 'application' ? '/compare' : '/grade',
    })
  }

  if (drafts > 0) {
    attention.push({
      id: 'draft-reviews',
      key: 'drafts',
      type: 'stale_review',
      title: 'Reviews Left in Draft',
      description: `${drafts} review draft${drafts === 1 ? '' : 's'} saved but not yet submitted.`,
      detail: 'Drafts are not counted in rankings until submitted.',
      count: drafts,
      severity: 'warning',
      tone: 'warn',
      action_label: 'View Scoreboard',
      action_url: '/scoreboard',
      to: '/scoreboard',
    })
  }

  if (graders_not_started > 0) {
    attention.push({
      id: 'graders-not-started',
      key: 'not_started',
      type: 'delinquent_grader',
      title: 'Graders Not Started',
      description: `${graders_not_started} reviewer${graders_not_started === 1 ? '' : 's'} have submitted zero reviews.`,
      detail: 'Team members with assigned queues who have not begun evaluation.',
      count: graders_not_started,
      severity: 'warning',
      tone: 'warn',
      action_label: 'View Scoreboard',
      action_url: '/scoreboard',
      to: '/scoreboard',
    })
  }

  if (graders_behind > 0) {
    attention.push({
      id: 'graders-behind',
      key: 'behind',
      type: 'delinquent_grader',
      title: 'Graders Behind Schedule',
      description: `${graders_behind} reviewer${graders_behind === 1 ? '' : 's'} have incomplete assignments.`,
      detail: 'Assigned reviews or comparisons remain open in queue.',
      count: graders_behind,
      severity: 'warning',
      tone: 'warn',
      action_label: 'View Scoreboard',
      action_url: '/scoreboard',
      to: '/scoreboard',
    })
  }

  if (undecided > 0) {
    attention.push({
      id: 'undecided-applicants',
      key: 'undecided',
      type: 'undecided_stage',
      title: 'Undecided Candidates',
      description: `${undecided} active candidate${undecided === 1 ? '' : 's'} progressing through the recruitment funnel.`,
      detail: 'Awaiting round advancement or final decision release.',
      count: undecided,
      severity: 'info',
      tone: 'ok',
      action_label: 'View Applicants',
      action_url: '/applicants',
      to: '/applicants',
    })
  }

  return {
    cycle,
    applicants,
    in_round,
    reviewed,
    awaiting_review,
    undecided,
    graders_total,
    graders_active,
    graders_not_started,
    graders_behind,
    total_reviews,
    drafts,
    stage_counts,
    attention,
  }
}

function createEmptyOverview(): AdminOverview {
  return {
    applicants: 0,
    in_round: 0,
    reviewed: 0,
    awaiting_review: 0,
    undecided: 0,
    graders_total: 0,
    graders_active: 0,
    graders_not_started: 0,
    graders_behind: 0,
    total_reviews: 0,
    drafts: 0,
    stage_counts: {
      application: 0,
      coffee_chat: 0,
      group_showcase: 0,
      decision: 0,
    },
    attention: [],
  }
}

// Pure simulation of MemberHome fetchMemberQueue logic
async function simulateFetchMemberQueue(
  queueItems: PairwiseComparisonQueueItem[],
  assignedApps: Application[],
  reviews: Review[],
  categories: { key: string }[],
  stage: Stage,
) {
  if (stage === 'application') {
    const assigned = queueItems.length
    const done = queueItems.filter((item) => item.comparison.submitted_at !== null).length
    const remaining = Math.max(0, assigned - done)

    return {
      stage,
      mode: 'pairwise' as const,
      assigned,
      done,
      remaining,
      pairwiseItems: queueItems,
    }
  }

  if (
    stage === 'coffee_chat' ||
    stage === 'group_showcase' ||
    stage === 'final_round'
  ) {
    const categoryIds = categories.map((c) => c.key)
    const reviewByApp = new Map<string, Review>(
      reviews.map((r) => [r.application_id, r]),
    )

    let done = 0
    for (const app of assignedApps) {
      const rev = reviewByApp.get(app.id)
      if (rev && rev.submitted_at) {
        if (categoryIds.length === 0 || isComplete(rev, categoryIds)) {
          done += 1
        }
      }
    }

    const assigned = assignedApps.length
    const remaining = Math.max(0, assigned - done)

    return {
      stage,
      mode: 'rubric' as const,
      assigned,
      done,
      remaining,
      assignedApps,
    }
  }

  return {
    stage,
    mode: 'decision' as const,
    assigned: 0,
    done: 0,
    remaining: 0,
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

      const res = await simulateGetAdminOverview(mockSupa, '')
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

      const res = await simulateGetAdminOverview(mockSupa, 'non-existent-uuid')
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

      const res = await simulateGetAdminOverview(mockSupa, 'c1')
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

      const res = await simulateGetAdminOverview(mockSupa, 'c1')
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

      const res = await simulateGetAdminOverview(mockSupa, 'c1')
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
      const res = await simulateGetAdminOverview(mockSupa, 'c1')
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

      const res = await simulateGetAdminOverview(mockSupa, 'c1')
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

      const res = await simulateGetAdminOverview(mockSupa, 'c1')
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
      const stats0 = await simulateFetchMemberQueue(queue0, [], [], [], 'application')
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
      const stats50 = await simulateFetchMemberQueue(queue50, [], [], [], 'application')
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
      const stats100 = await simulateFetchMemberQueue(queue100, [], [], [], 'application')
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

      const stats = await simulateFetchMemberQueue(
        [],
        assignedApps,
        reviews,
        categories,
        'coffee_chat',
      )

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

      const res = await simulateGetAdminOverview(mockSupa, 'c1')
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

      const res = await simulateGetAdminOverview(mockSupa, 'c1')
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

      const res = await simulateGetAdminOverview(mockSupa, 'c1')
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
