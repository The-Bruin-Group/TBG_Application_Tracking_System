import { conflict } from './errors'

export type RoundPhase = 'setup' | 'grading' | 'deliberation' | 'closed'

/**
 * Refuse a write outside the round phases that allow it.
 *
 * This replaced the phase half of protect_review_phase and
 * protect_deliberation_vote_phase (both dropped in stage 3d, so this is now the
 * only phase rule). Those triggers let admins through, so the caller decides
 * that too: data functions call this only for non-admins, e.g.
 *
 *   if (!isAdmin(actor)) requirePhase(cycle, ['grading', 'deliberation'], 'reviews')
 *
 * 409 rather than 403: the actor is allowed to do this, just not right now.
 */
export function requirePhase(
  cycle: { current_phase: RoundPhase },
  allowed: readonly RoundPhase[],
  what: string,
): void {
  if (!allowed.includes(cycle.current_phase)) {
    throw conflict(`${what} can only be changed during the ${allowed.join(' or ')} phase`)
  }
}
