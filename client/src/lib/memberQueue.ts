import type { Application, PairwiseComparisonQueueItem, Review, Stage } from '../types'
import { isComplete, isLiveRound, roundLabel } from '../types'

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

  if (isLiveRound(stage)) {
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

/** What this round asks of a member, and the words for it. */
export function roundBrief(stage: Stage, stats: Pick<MemberQueueStats, 'assigned' | 'remaining'> | null) {
  // An empty queue is not a finished one: nobody has been given work, or picked it.
  const started = (stats?.assigned ?? 0) > 0
  const caughtUp = started && stats?.remaining === 0
  switch (stage) {
    case 'application':
      return {
        headline: 'Welcome to Resume Review',
        hint: caughtUp
          ? 'You have finished every comparison assigned to you.'
          : started
            ? 'Start your comparisons below.'
            : 'No comparisons are assigned to you yet.',
        cta: caughtUp ? 'Review your comparisons' : started ? 'Get started' : null,
      }

    case 'coffee_chat':
    case 'group_showcase':
    case 'final_round':
      return {
        headline: `Welcome to ${roundLabel(stage)}`,
        hint: !caughtUp
          ? 'Pick your group first, then start your review.'
          : stage === 'coffee_chat'
            ? 'You have reviewed everyone in your groups.'
            : 'You have reviewed everyone in your groups. Interviews are graded separately.',
        cta: caughtUp ? 'View your groups' : 'Pick your group',
      }

    case 'decision':
      return {
        headline: 'Deliberation round',
        hint: 'There is nothing to review right now.',
        cta: null,
      }
  }
}
