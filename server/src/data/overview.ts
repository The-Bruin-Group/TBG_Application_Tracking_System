import type { Bindings, Stage } from '../types'
import type { Actor } from '../authz/actor'
import { requireAdmin } from '../authz/policies'
import { cohortStage, roundLabel } from '../lib/stages'
import { serviceClient } from './client'
import { chunks } from './shape'

/** The database client, typed from the one data/client.ts builds. */
type Db = ReturnType<typeof serviceClient>

/** The cycle columns the overview shows. */
type Cycle = Record<string, unknown> & { id: string; current_stage: Stage }

/** Where an admin grades each round (client/src/types reviewRouteForStage, admin branch). */
const ADMIN_REVIEW_ROUTE: Record<Stage, string> = {
  application: '/compare',
  coffee_chat: '/grade',
  group_showcase: '/grade',
  final_round: '/grade',
  decision: '/deliberation',
}

/**
 * Live Admin & Dashboard Overview API.
 *
 * Provides real-time metrics for recruitment funnel stage progression,
 * reviewer grading coverage, workload bottlenecks, and actionable attention blockers.
 */

export type AttentionType =
  | 'unassigned'
  | 'delinquent_grader'
  | 'tie_breaker'
  | 'stale_review'
  | 'undecided_stage'
  | 'awaiting_first_review'
  | 'drafts'
  | 'undecided'
  | 'not_started'
  | 'behind'

export interface OverviewAttentionItem {
  id: string
  key: string
  type: AttentionType
  title: string
  description: string
  detail: string
  count: number
  severity: 'warning' | 'error' | 'info'
  tone: 'warn' | 'ok'
  action_label?: string
  action_url?: string
  to: string
}

export interface ReviewerProgressSummary {
  id: string
  name: string
  assigned: number
  completed: number
}

export interface DecisionBreakdown {
  advanced: number
  hold: number
  rejected: number
  pending: number
}

export interface AdminOverview {
  cycle?: Cycle
  applicants: number
  in_round: number
  reviewed: number
  awaiting_review: number
  undecided: number
  graders_total: number
  graders_active: number
  graders_not_started: number
  graders_behind: number
  total_reviews: number
  drafts: number
  /** Where each application sits now, rejected ones included. */
  stage_counts: Record<string, number>
  /** How many got at least as far as each stage, whatever happened after. */
  reached_counts: Record<string, number>
  attention: OverviewAttentionItem[]
  decisions: DecisionBreakdown
  reviewer_breakdown: ReviewerProgressSummary[]
}

/** The admin home's overview of a cycle (admin only). */
export async function adminOverview(env: Bindings, actor: Actor, cycleId: string): Promise<AdminOverview> {
  requireAdmin(actor)
  return computeAdminOverview(cycleId, serviceClient(env))
}

/** Rows per page, and the most pages one read takes (subrequest budget). */
const PAGE = 1000
const MAX_PAGES = 25

/**
 * Every row of a read, a page at a time. PostgREST silently stops an unpaged
 * select at 1,000 rows, which turns a count into a wrong number. `read` must
 * order by something unique, or pages can repeat and skip rows.
 */
async function everyRow<T>(
  what: string,
  read: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * PAGE
    const { data, error } = await read(from, from + PAGE - 1)
    if (error) throw new Error(`Failed to load ${what} for overview: ${error.message}`)
    rows.push(...(data ?? []))
    if (!data || data.length < PAGE) return rows
  }
  console.warn(`overview: stopped after ${MAX_PAGES * PAGE} ${what}`)
  return rows
}

/**
 * Loads complete overview metrics for the specified cycle. `db` is a parameter
 * so the tests run this exact function against a stub.
 */
export async function computeAdminOverview(cycleId: string, db: Db): Promise<AdminOverview> {
  if (!cycleId) {
    return createEmptyOverview()
  }

  // 1. Query cycle details
  const { data: cycleData, error: cycleErr } = await db
    .from('cycles')
    .select(
      'id, name, season, year, is_active, current_stage, applications_open_at, applications_close_at, round_started_at, round_ends_at, decisions_release_at',
    )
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
  const currentCohort = cohortStage(currentStage)

  // 2. Query all applications in this cycle
  const allApps = await everyRow('applications', (from, to) =>
    db
      .from('applications')
      .select('id, stage, status, pool, applicant_id')
      .eq('cycle_id', cycleId)
      .order('id')
      .range(from, to),
  )
  const activeApps = allApps.filter((a) => a.status !== 'withdrawn')
  const applicants = activeApps.length

  // Cohort occupancy. Group Showcase and Final Round are one gate, so there is
  // no separate `final_round` bucket -- candidates in either interview event sit
  // at `group_showcase`.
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

  // A rejection leaves the stage where the candidate was cut, so whoever sits
  // at a later stage passed through every earlier one: add up from the end.
  const reached_counts: Record<string, number> = {}
  let reached = 0
  for (const stage of ['decision', 'group_showcase', 'coffee_chat', 'application']) {
    reached += stage_counts[stage]
    reached_counts[stage] = reached
  }

  const inRoundApps = activeApps.filter(
    (a) =>
      a.stage === currentCohort &&
      a.status !== 'accepted' &&
      a.status !== 'rejected',
  )
  const in_round = inRoundApps.length

  const undecidedApps = activeApps.filter(
    (a) => a.status !== 'accepted' && a.status !== 'rejected',
  )
  const undecided = undecidedApps.length
  const inRoundIds = inRoundApps.map((a) => a.id)

  let graders_total = 0
  let graders_active = 0
  let graders_not_started = 0
  let graders_behind = 0
  let total_reviews = 0
  let drafts = 0
  let reviewed = 0
  let awaiting_review = 0
  let unassignedCount = 0
  // Grader counts (graders_*, reviewer_breakdown) are resume-round only. That
  // round hands out work that can be counted — pairwise assignments. Later
  // rounds are claimed a group at a time (claims pile up as graders switch) and
  // the final round gives every grader everyone with no assignment at all, so
  // per-grader "assigned" numbers there read wrong or blank. They stay zero.
  let pwProg: any[] = []

  if (currentStage === 'application') {
    // -------------------------------------------------------------------------
    // Round 1 Resume Screen: Pairwise Comparison Queue
    // -------------------------------------------------------------------------
    const { data, error: pwErr } = await db.rpc('pairwise_reviewer_progress', { p_cycle: cycleId })
    if (pwErr) throw new Error(`Failed to load grader progress for overview: ${pwErr.message}`)
    pwProg = data ?? []
    graders_total = pwProg.length
    graders_active = pwProg.filter((p: any) => (p.submitted || 0) > 0).length
    graders_not_started = pwProg.filter((p: any) => (p.assigned || 0) > 0 && (p.submitted || 0) === 0).length
    graders_behind = pwProg.filter((p: any) => (p.open || 0) > 0).length
    total_reviews = pwProg.reduce((acc: number, p: any) => acc + (p.submitted || 0), 0)

    const comparisons = await everyRow('comparisons', (from, to) =>
      db
        .from('pairwise_comparisons')
        .select('id, application_a_id, application_b_id, winner_application_id, submitted_at, reviewer_id')
        .eq('cycle_id', cycleId)
        .order('id')
        .range(from, to),
    )
    drafts = comparisons.filter((c) => c.submitted_at === null).length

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

    reviewed = inRoundApps.filter((a) => evaluatedAppIds.has(a.id)).length
    awaiting_review = Math.max(0, in_round - reviewed)
    unassignedCount = inRoundApps.filter((a) => !assignedAppIds.has(a.id)).length
  } else if (currentStage !== 'decision') {
    // -------------------------------------------------------------------------
    // Interview Rounds: 1-5 Rubric Reviews
    // -------------------------------------------------------------------------
    // Showcase and Final Round are one round graded in two parts; a candidate is
    // reviewed once both are.
    const parts: Stage[] = currentCohort === 'group_showcase' ? ['group_showcase', 'final_round'] : [currentStage]
    // `key` is unique within an application, so with it the order is too.
    const stageRows = async (table: string, columns: string, key: string, stage: Stage): Promise<any[]> => {
      const batches = await Promise.all(
        chunks(inRoundIds).map((ids) =>
          everyRow<any>(table, (from, to) =>
            db
              .from(table)
              .select(columns)
              .eq('stage', stage)
              .in('application_id', ids)
              .order('application_id')
              .order(key)
              .range(from, to),
          ),
        ),
      )
      return batches.flat()
    }

    const [graded, assignments] = await Promise.all([
      Promise.all(
        parts.map(async (part) => {
          const [reviews, scores] = await Promise.all([
            stageRows('reviews', 'id, application_id, submitted_at', 'reviewer_id', part),
            stageRows('review_scores', 'application_id, is_complete, submitted_at', 'reviewer_id', part),
          ])
          const complete = scores.filter((s) => s.is_complete && s.submitted_at !== null)
          return {
            drafts: reviews.filter((r) => r.submitted_at === null).length,
            // Counted from the reviews themselves, not from who was assigned what.
            total: complete.length,
            appIds: new Set<string>(
              [...complete, ...reviews.filter((r) => r.submitted_at !== null)].map((r) => r.application_id),
            ),
          }
        }),
      ),
      // Interviews are picked up, never assigned, so only the first part counts.
      stageRows('review_assignments', 'application_id', 'reviewer_id', parts[0]),
    ])

    drafts = graded.reduce((n, g) => n + g.drafts, 0)
    total_reviews = graded.reduce((n, g) => n + g.total, 0)
    const assignedAppIds = new Set<string>(assignments.map((a) => a.application_id))
    reviewed = inRoundApps.filter((a) => graded.every((g) => g.appIds.has(a.id))).length
    awaiting_review = Math.max(0, in_round - reviewed)
    unassignedCount = inRoundApps.filter((a) => !assignedAppIds.has(a.id)).length
  } else {
    // -------------------------------------------------------------------------
    // Decision Round: Deliberations
    // -------------------------------------------------------------------------
    reviewed = in_round
    awaiting_review = 0
    drafts = 0
    unassignedCount = 0
  }

  // Construct Attention Items
  const attention: OverviewAttentionItem[] = []
  // Grading lives on a different screen each round; this overview only ever
  // renders for admins, so resolve the round's entry point once for them.
  const reviewRoute = ADMIN_REVIEW_ROUTE[currentStage]

  if (unassignedCount > 0) {
    attention.push({
      id: 'unassigned-applicants',
      key: 'unassigned',
      type: 'unassigned',
      title: 'Unassigned Candidates',
      description: `${unassignedCount} candidate${unassignedCount === 1 ? '' : 's'} in ${roundLabel(currentStage)} lack reviewer assignments.`,
      detail: 'Assign team members to review these candidates.',
      count: unassignedCount,
      severity: 'warning',
      tone: 'warn',
      action_label: currentStage === 'application' ? 'Pairwise Queue' : 'Assign Reviewers',
      action_url: currentStage === 'application' ? '/compare' : '/applicants?show=unassigned',
      to: currentStage === 'application' ? '/compare' : '/applicants?show=unassigned',
    })
  }

  if (awaiting_review > 0) {
    attention.push({
      id: 'awaiting-review',
      key: 'awaiting_first_review',
      type: 'stale_review',
      title: 'Awaiting Reviews',
      description: `${awaiting_review} candidate${awaiting_review === 1 ? '' : 's'} in ${roundLabel(currentStage)} need review completion.`,
      detail: 'Pending evaluation before decisions can be finalized.',
      count: awaiting_review,
      severity: awaiting_review > 0 ? 'warning' : 'info',
      tone: awaiting_review > 0 ? 'warn' : 'ok',
      action_label: currentStage === 'application' ? 'Pairwise Queue' : 'Grading',
      action_url: reviewRoute,
      to: reviewRoute,
    })
  }

  // Resume round only, like the Grader Progress page it links to: in the rounds
  // after it, drafts are simply grading in progress (the grading screen saves
  // as graders type), and there is no scoreboard to send anyone to.
  if (currentStage === 'application' && drafts > 0) {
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
      action_url: '/applicants?show=undecided',
      to: '/applicants?show=undecided',
    })
  }

  const decisions: DecisionBreakdown = {
    advanced: activeApps.filter((a) => a.status === 'accepted').length,
    hold: activeApps.filter((a) => a.status === 'in_progress' && a.stage !== currentCohort).length,
    rejected: activeApps.filter((a) => a.status === 'rejected').length,
    pending: activeApps.filter((a) => a.status === 'in_progress' && a.stage === currentCohort).length,
  }

  const reviewer_breakdown: ReviewerProgressSummary[] = []
  if (currentStage === 'application' && pwProg && Array.isArray(pwProg)) {
    for (const p of pwProg) {
      reviewer_breakdown.push({
        id: p.reviewer_id || p.reviewer?.id || String(Math.random()),
        name: p.full_name || p.reviewer?.full_name || 'Reviewer',
        assigned: p.assigned || 0,
        completed: p.submitted || 0,
      })
    }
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
    reached_counts,
    attention,
    decisions,
    reviewer_breakdown,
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
    reached_counts: {
      application: 0,
      coffee_chat: 0,
      group_showcase: 0,
      decision: 0,
    },
    attention: [],
    decisions: {
      advanced: 0,
      hold: 0,
      rejected: 0,
      pending: 0,
    },
    reviewer_breakdown: [],
  }
}
