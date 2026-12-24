import { apiGet } from '../lib/api'
import type { Cycle } from '../types'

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

/**
 * The admin home's overview of a cycle. Computed in the Worker (it reads every
 * application and comparison in the cycle), so the page makes one request.
 */
export async function getAdminOverview(cycleId: string): Promise<AdminOverview> {
  if (!cycleId) return createEmptyOverview()
  return apiGet<AdminOverview>(`/api/reports/overview?cycle_id=${encodeURIComponent(cycleId)}`)
}

export function createEmptyOverview(): AdminOverview {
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
