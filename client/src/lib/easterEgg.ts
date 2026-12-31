/**
 * The mid-round reward: a reviewer who has judged this many comparisons gets
 * interrupted once with something to look at. A second one waits at the end of
 * the queue.
 *
 * 40 is the halfway mark of a full reviewer queue, so it lands when the grind
 * is most real.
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

/** The same, for the reward at the end of the queue. */
export function finishEggSeenKey(cycleId: string, userId: string): string {
  return `${eggSeenKey(cycleId, userId)}:finished`
}

/**
 * Which reward this reviewer has earned, if any.
 *
 * Finishing wins over halfway, so a queue of 40 or fewer gives one egg at the
 * end instead of two in a row.
 *
 * `isOwnQueue` is the one that is easy to miss. An admin can point the compare
 * screen at the whole pool rather than their own assignments, and then the
 * completed count is everyone's work added together, which sails past 40 on
 * the first load and hands the admin a reward for other people's reviewing.
 * An egg is only ever earned on a reviewer's own queue.
 */
export function earnedEgg(opts: {
  completed: number
  total: number
  isOwnQueue: boolean
}): 'halfway' | 'finished' | null {
  const { completed, total, isOwnQueue } = opts
  if (!isOwnQueue || total === 0) return null
  if (completed >= total) return 'finished'
  return completed >= EGG_THRESHOLD ? 'halfway' : null
}
