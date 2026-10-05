import type { Stage } from '../types'

/**
 * Candidate flags for the deliberation screen — "come back to this one".
 *
 * A flag is a working note an admin leaves on a candidate mid-meeting. It is
 * saved per browser, not on the server: flags are one admin's shortlist for
 * the round they are sitting in, so there is no table, no migration, and no
 * sharing between the people in the room. The trade-off is deliberate and the
 * screen says as much — see the title on the filter toggle.
 *
 * Everything here is pure and storage-guarded, which is what lets the suite
 * exercise the parts that carry judgement (what a malformed payload means,
 * which flags count) without a DOM. The React wrapper is
 * components/useCandidateFlags.ts.
 *
 * Should flags ever need to be shared, this module is the only one that
 * changes shape: the reads and writes below become calls into
 * api/deliberation.ts, and the hook, the predicate and the components stay as
 * they are.
 */

export const FLAGS_KEY_PREFIX = 'tbg_deliberation_flags'

/**
 * Where one round's flags live.
 *
 * Keyed by cycle *and* stage, like reviews and votes: a flag means "revisit
 * them in this round's discussion", so Round 1's flags have no business
 * surviving into Coffee Chat. Each round starts clean.
 */
export function flagsKey(cycleId: string, stage: Stage): string {
  return `${FLAGS_KEY_PREFIX}:${cycleId}:${stage}`
}

/**
 * The flagged application ids under a key.
 *
 * Storage can throw (private mode, blocked site data) and can hold anything at
 * all — a half-written value, or a payload from an older shape of this
 * feature. Every one of those is treated as "no flags" rather than allowed to
 * throw during a render: losing a flag costs an admin one click, while a throw
 * here would take the whole deliberation screen down mid-meeting.
 */
export function readFlags(key: string): Set<string> {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(key)
  } catch {
    return new Set()
  }
  if (!raw) return new Set()

  try {
    const parsed: unknown = JSON.parse(raw)
    // A bare object parses fine and would otherwise spread into nothing,
    // silently reading as "no flags saved" rather than "this is not a flag list".
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((id): id is string => typeof id === 'string' && id.length > 0))
  } catch {
    return new Set()
  }
}

/** Saves a round's flags. A browser that cannot store keeps them for the visit. */
export function writeFlags(key: string, ids: Set<string>): void {
  try {
    localStorage.setItem(key, JSON.stringify([...ids]))
  } catch {
    // The flag still works for this visit, it just doesn't outlive it.
  }
}

/**
 * How many flags belong to candidates the roster is actually showing.
 *
 * A flagged candidate can leave the round — withdrawn, purged, or moved out of
 * the cohort — and their id stays in storage. Counting the raw set would then
 * offer "Flagged · 4" against three visible rows, and filtering to flagged
 * would look broken. The stored id is left alone: it costs nothing, and it
 * comes back if that candidate does.
 */
export function visibleFlagCount(
  flags: Set<string>,
  candidates: { application: { id: string } }[],
): number {
  let n = 0
  for (const c of candidates) if (flags.has(c.application.id)) n += 1
  return n
}

/**
 * Whether a candidate passes the flagged-only filter.
 *
 * Flagging is orthogonal to the decision filter, not another value of it: a
 * candidate can be flagged *and* advancing, and "the flagged people I am about
 * to advance" is the most useful question on the screen. Keeping this a
 * separate predicate is what keeps that question expressible.
 */
export function passesFlagFilter(
  flags: Set<string>,
  appId: string,
  flaggedOnly: boolean,
): boolean {
  return !flaggedOnly || flags.has(appId)
}
