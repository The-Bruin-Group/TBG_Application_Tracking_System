import type { DeliberationVoteTally } from '../api/deliberation'
import { COHORT_STAGES, type Stage } from '../types'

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

/**
 * The round a vote on this candidate is about: the one being deliberated. Someone
 * already advanced sits in a later round, and a vote saved there would be missing
 * from this round's count and turn up in the next. Someone cut earlier keeps their
 * own. Deciding the showcase moves people to Decision, so that is still the showcase.
 */
export function voteRound(candidateStage: Stage, cycleStage: Stage): Stage {
  const place = (s: Stage) => COHORT_STAGES.indexOf(s === 'final_round' ? 'group_showcase' : s)
  const round = COHORT_STAGES[Math.min(place(candidateStage), place(cycleStage))]
  return round === 'decision' ? 'group_showcase' : round
}

/** Whether that round is the one being deliberated. Members can't change votes from earlier ones. */
export const isVoteOpen = (round: Stage, cycleStage: Stage): boolean => round === voteRound(cycleStage, cycleStage)
