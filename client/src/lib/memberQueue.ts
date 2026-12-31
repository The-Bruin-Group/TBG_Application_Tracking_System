import type { Application, PairwiseComparisonQueueItem, Review, Stage } from '../types'
import { isComplete, isLiveRound } from '../types'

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
export function roundBrief(stage: Stage, stats: Pick<MemberQueueStats, 'assigned' | 'done'> | null) {
  // An empty queue is not a finished one: nobody has been given work, or picked it.
  const { assigned, done } = stats ?? { assigned: 0, done: 0 }
  const caughtUp = assigned > 0 && done === assigned
  switch (stage) {
    case 'application':
      if (assigned === 0) {
        return { headline: 'No comparisons yet', hint: 'They show up here once an admin hands them out.', cta: null }
      }
      return {
        headline: caughtUp ? `All ${assigned} comparisons done` : `${done} of ${assigned} comparisons done`,
        hint: caughtUp
          ? 'That’s everything you were given. Thank you!'
          : 'Read two resumes, then pick the stronger one. Names are hidden.',
        cta: caughtUp ? 'See your comparisons' : done > 0 ? 'Keep comparing' : 'Start comparing',
      }

    case 'coffee_chat':
    case 'group_showcase':
    case 'final_round':
      if (assigned === 0) {
        return { headline: 'Pick your group', hint: 'Then score everyone in it.', cta: 'Pick your group' }
      }
      return {
        headline: caughtUp ? 'Everyone in your groups is scored' : `${done} of ${assigned} people scored`,
        hint: stage === 'coffee_chat' ? 'These are the people in your groups.' : 'These are the people in your groups. Interviews are graded separately.',
        cta: caughtUp ? 'See your groups' : done > 0 ? 'Keep grading' : 'Start grading',
      }

    case 'decision':
      return { headline: 'Nothing to review right now', hint: 'Grading is finished for this season.', cta: null }
  }
}
