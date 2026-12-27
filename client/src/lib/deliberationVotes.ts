import type { DeliberationVoteTally } from '../api/deliberation'

export interface VoteTally {
  yes: number
  no: number
}

/** Votes by application. */
export function talliesByApp(rows: DeliberationVoteTally[]): Map<string, VoteTally> {
  return new Map(rows.map((r) => [r.application_id, { yes: r.yes_votes, no: r.no_votes }]))
}

/** Yes votes as a whole percentage of all votes, or "N/A" when nobody has voted. */
export function yesPercent({ yes, no }: VoteTally): string {
  const total = yes + no
  return total === 0 ? 'N/A' : `${Math.round((yes / total) * 100)}%`
}
