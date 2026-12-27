import type { DeliberationVoteTally } from '../api/deliberation'

export interface VoteTally {
  yes: number
  no: number
}

/**
 * Votes by application. Group Showcase and Final Round arrive as separate rows
 * for the same person; the one with more votes is shown, never the sum, since
 * one member may have voted in both.
 */
export function talliesByApp(rows: DeliberationVoteTally[]): Map<string, VoteTally> {
  const map = new Map<string, VoteTally>()
  for (const r of rows) {
    const existing = map.get(r.application_id)
    if (!existing || r.yes_votes + r.no_votes > existing.yes + existing.no) {
      map.set(r.application_id, { yes: r.yes_votes, no: r.no_votes })
    }
  }
  return map
}

/** Yes votes as a whole percentage of all votes, or "N/A" when nobody has voted. */
export function yesPercent({ yes, no }: VoteTally): string {
  const total = yes + no
  return total === 0 ? 'N/A' : `${Math.round((yes / total) * 100)}%`
}
