import type { DeliberationCandidate, RoundEmailResult } from '../api/deliberation'
import type { Stage } from '../types'
import type { DecisionGroups } from './decisionExport'
import { matchesPerson } from './personSearch'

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
    if (excludeAlreadyNotified && c.notified_at) continue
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
    ? pool.filter((c) => !c.notified_at)
    : pool
  return shown.filter((c) => matchesPerson(c.application, search))
}

/** Which template an advancing candidate gets at the end of each round. */
export function advancingTemplateType(stage: Stage): 'coffee_chat' | 'group_showcase' | 'accepted' {
  if (stage === 'coffee_chat') return 'group_showcase'
  if (stage === 'group_showcase' || stage === 'final_round' || stage === 'decision') return 'accepted'
  return 'coffee_chat'
}

/** The badge for someone whose decision changed after they were emailed. */
export function toldLabel(told: 'advancing' | 'rejected', stage: Stage): string {
  if (told === 'rejected') return 'Told not selected'
  return advancingTemplateType(stage) === 'accepted' ? 'Told accepted' : 'Told advancing'
}

/** A warning that some of these emails contradict an earlier one, or null if none do. */
export function correctionNotice(corrected: number): string | null {
  if (corrected === 0) return null
  return corrected === 1
    ? '1 candidate was already emailed a different decision for this round. This email corrects it, so check the wording.'
    : `${corrected} candidates were already emailed a different decision for this round. These emails correct it, so check the wording.`
}

/** What a send did, one line per outcome that happened. */
export function sendSummary(result: RoundEmailResult): string[] {
  const emails = (n: number) => `${n} ${n === 1 ? 'email' : 'emails'}`
  const lines = [`${emails(result.sent)} sent.`]
  if (result.errors > 0) lines.push(`${emails(result.errors)} failed to send. Those candidates are still ready to send to.`)
  if (result.unrecorded > 0) {
    lines.push(`${emails(result.unrecorded)} went out but couldn't be marked as sent. Don't send to those candidates again.`)
  }
  return [...lines, ...leftOut(result)]
}

/** Why anyone on the list gets no email, one line per reason that applies. */
export function leftOut(counts: Pick<RoundEmailResult, 'already_notified' | 'no_email' | 'changed'>): string[] {
  const lines: string[] = []
  if (counts.already_notified > 0) lines.push(`${counts.already_notified} skipped: already emailed for this round.`)
  if (counts.no_email > 0) lines.push(`${counts.no_email} skipped: no email address.`)
  if (counts.changed > 0) lines.push(`${counts.changed} skipped: they withdrew or their decision changed.`)
  return lines
}
