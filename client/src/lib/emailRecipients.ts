import type { DeliberationCandidate } from '../api/deliberation'
import type { Stage } from '../types'
import type { DecisionGroups } from './decisionExport'

/** Resend's free tier sends at most this many emails a day. */
export const RESEND_DAILY_CAP = 100

export function exceedsDailyCap(recipientCount: number): boolean {
  return recipientCount > RESEND_DAILY_CAP
}

/**
 * Who the Email page ticks when a round's roster loads: everyone with a
 * decision (advancing or rejected), minus anyone already emailed when the
 * admin is excluding them. Undecided candidates are never preselected: only
 * the two decided groups can be sent to.
 *
 * Built on partitionByDecision rather than its own stage comparison. The page
 * used to test `app.stage !== cycle.current_stage`, which is never equal in
 * the final round (candidates stay at group_showcase), so every undecided
 * candidate came up ticked.
 */
export function defaultRecipientIds(
  groups: DecisionGroups,
  excludeAlreadyNotified: boolean,
): Set<string> {
  const ids = new Set<string>()
  for (const c of [...groups.advancing, ...groups.rejected]) {
    if (excludeAlreadyNotified && c.application.decision_notified_at) continue
    ids.add(c.application.id)
  }
  return ids
}

/** The candidate list the page shows: optional notified filter, then search by name, email or major. */
export function filterRecipients(
  pool: DeliberationCandidate[],
  excludeAlreadyNotified: boolean,
  search: string,
): DeliberationCandidate[] {
  const shown = excludeAlreadyNotified
    ? pool.filter((c) => !c.application.decision_notified_at)
    : pool
  const q = search.trim().toLowerCase()
  if (!q) return shown
  return shown.filter(
    (c) =>
      c.application.full_name.toLowerCase().includes(q) ||
      c.application.email.toLowerCase().includes(q) ||
      (c.application.major?.toLowerCase().includes(q) ?? false),
  )
}

/** Which template an advancing candidate gets at the end of each round. */
export function advancingTemplateType(stage: Stage): 'coffee_chat' | 'group_showcase' | 'accepted' {
  if (stage === 'coffee_chat') return 'group_showcase'
  if (stage === 'group_showcase' || stage === 'final_round' || stage === 'decision') return 'accepted'
  return 'coffee_chat'
}
