import type { Application, PairwiseComparisonQueueItem, Review, Stage } from '../types'
import { isComplete } from '../types'

/** A reviewer's workload for the current stage, as shown on the member home. */
export interface MemberQueueStats {
  stage: Stage
  mode: 'pairwise' | 'rubric' | 'decision'
  assigned: number
  done: number
  remaining: number
  pairwiseItems?: PairwiseComparisonQueueItem[]
  assignedApps?: Application[]
}

/** The already-fetched rows the summary is computed from. */
export interface MemberQueueData {
  pairwiseItems?: PairwiseComparisonQueueItem[]
  apps?: Application[]
  reviews?: Review[]
  categoryKeys?: string[]
}

/**
 * Reduce a reviewer's fetched queue into assigned/done/remaining counts. Pure —
 * `fetchMemberQueue` loads the rows and hands them here, and tests exercise this
 * same function directly. During the application round work is pairwise; interview
 * rounds are rubric (a review counts as done only when submitted and, if the round
 * has categories, complete); the decision round has no reviewer queue.
 */
export function summarizeMemberQueue(stage: Stage, data: MemberQueueData): MemberQueueStats {
  if (stage === 'application') {
    const items = data.pairwiseItems ?? []
    const assigned = items.length
    const done = items.filter((item) => item.comparison.submitted_at !== null).length
    return { stage, mode: 'pairwise', assigned, done, remaining: Math.max(0, assigned - done), pairwiseItems: items }
  }

  if (stage === 'coffee_chat' || stage === 'group_showcase' || stage === 'final_round') {
    const apps = data.apps ?? []
    const reviews = data.reviews ?? []
    const categoryIds = data.categoryKeys ?? []
    const reviewByApp = new Map<string, Review>(reviews.map((r) => [r.application_id, r]))

    let done = 0
    for (const app of apps) {
      const rev = reviewByApp.get(app.id)
      if (rev && rev.submitted_at) {
        if (categoryIds.length === 0 || isComplete(rev, categoryIds)) done += 1
      }
    }

    const assigned = apps.length
    return { stage, mode: 'rubric', assigned, done, remaining: Math.max(0, assigned - done), assignedApps: apps }
  }

  return { stage, mode: 'decision', assigned: 0, done: 0, remaining: 0 }
}
