/**
 * The mid-round reward: a reviewer who has judged this many comparisons gets
 * interrupted once with something to look at.
 *
 * 40 is the halfway mark of a full reviewer queue, so it lands when the grind
 * is most real rather than at the very end, where a reward is just a goodbye.
 */
export const EGG_THRESHOLD = 40

/**
 * Where "you have already had your egg" is remembered, per reviewer per cycle.
 *
 * Keyed by both because a cycle is the unit of work the threshold counts
 * within, and because an admin and a member can share a browser on a club
 * laptop — one person's reward should not spend the other's.
 */
export function eggSeenKey(cycleId: string, userId: string): string {
  return `tbg:egg-seen:${cycleId}:${userId}`
}

/**
 * Whether to interrupt this reviewer right now.
 *
 * `isOwnQueue` is the one that is easy to miss. An admin can point the compare
 * screen at the whole pool rather than their own assignments, and then the
 * completed count is everyone's work added together — which sails past 40 on
 * the first load and hands the admin a reward for other people's reviewing.
 * The egg is only ever earned on a reviewer's own queue.
 */
export function shouldShowEarnedEgg(opts: {
  completed: number
  alreadySeen: boolean
  isOwnQueue: boolean
}): boolean {
  const { completed, alreadySeen, isOwnQueue } = opts
  return isOwnQueue && !alreadySeen && completed >= EGG_THRESHOLD
}
