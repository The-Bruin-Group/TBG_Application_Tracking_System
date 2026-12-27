import type { Cycle, Stage } from '../types'
import { STAGE_ORDER } from '../types'
import { planCoverage, type CoveragePlan } from './pairwiseMatching'

export type SignupStage = Exclude<Stage, 'decision'>

/** The rounds staff can sign up for, in order. */
export const SIGNUP_STAGES: SignupStage[] = ['application', 'coffee_chat', 'group_showcase', 'final_round']

/**
 * Whether members can still change their own sign-up: any round still ahead, or
 * the current one while it is in setup. Interviews share the showcase's round
 * and come later in it, so that one stays open until grading ends. The Worker enforces the same rule
 * (data/roundSignups.signupOpen); this only decides what to show.
 */
export function signupOpen(cycle: Pick<Cycle, 'current_stage' | 'current_phase'>, stage: SignupStage): boolean {
  if (stage === 'final_round' && cycle.current_stage === 'group_showcase') {
    return cycle.current_phase === 'setup' || cycle.current_phase === 'grading'
  }
  const ahead = STAGE_ORDER.indexOf(stage) - STAGE_ORDER.indexOf(cycle.current_stage)
  return ahead > 0 || (ahead === 0 && cycle.current_phase === 'setup')
}

/**
 * The generator's reviewers until an admin picks others: whoever signed up, or
 * every active reviewer when nobody has, so a cycle that never used sign-ups
 * still works. Someone signed up but since deactivated is dropped.
 */
export function defaultReviewerIds(activeIds: string[], signedUpIds: string[]): string[] {
  const signedUp = new Set(signedUpIds)
  const chosen = activeIds.filter((id) => signedUp.has(id))
  return chosen.length > 0 ? chosen : activeIds
}

/** Who a saved edit adds and removes. */
export function selectionChanges(before: string[], after: string[]): { added: string[]; removed: string[] } {
  const was = new Set(before)
  const is = new Set(after)
  return { added: after.filter((id) => !was.has(id)), removed: before.filter((id) => !is.has(id)) }
}

/**
 * The coverage this many sign-ups would give before any comparison exists. An
 * estimate from headcounts alone; the generator recomputes it from the real pool.
 */
export function forecastCoverage(candidateCount: number, reviewerCount: number): CoveragePlan {
  return planCoverage({
    candidates: Array.from({ length: candidateCount }, (_, i) => ({ id: String(i), pool: 'freshman' as const })),
    currentCoverage: new Map(),
    reviewerLoads: Array.from({ length: reviewerCount }, (_, i) => ({ id: String(i), assigned: 0 })),
  })
}
