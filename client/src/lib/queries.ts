import { listApplications, listUsers } from '../api/applications'
import { listAttendance, type AttendanceRecord } from '../api/attendance'
import { listPnmGroups, type PnmGroup } from '../api/groups'
import { listReferrals } from '../api/referrals'
import { getAdjustedScores, type AdjustedScore } from '../api/scoring'
import type { Application, Referral, Stage, User } from '../types'

/**
 * Query keys and fetchers for the reads more than one screen makes.
 *
 * The screens grew their own copies of these: the roster is read by Applicants,
 * Check-in and the ranked tables, and each one fetched it again on mount. That
 * payload is the heaviest in the app — every application in the cycle, every
 * column, plus a signed headshot URL per row, which is a Storage signing batch
 * on top of the rows themselves. Navigating between three screens that all show
 * the same cohort fetched it three times.
 *
 * Defining the key in one place is the whole point. Two screens that pass the
 * same arguments through slightly different key shapes get two cache entries
 * and share nothing, and nothing warns you — the app simply stays as slow as it
 * was. A factory makes that impossible to get wrong by accident.
 *
 * Two rules for anything added here:
 *
 * 1. Every argument that changes the response belongs in the key. A read keyed
 *    by cycle but filtered by stage will serve one stage's answer for another.
 *
 * 2. A response that depends on WHO is asking must carry that in the key.
 *    getAdjustedScores is admin-only and returns an empty list to a member, so
 *    the roster keys it by role — without that, a member's empty result is
 *    served to an admin out of the cache. Shared keys turn a role-dependent
 *    payload into a cross-role leak if this is skipped, so such reads are kept
 *    out of this module unless the key names the role.
 */

/**
 * Every application in a cycle, with signed headshot URLs (staff only).
 *
 * Each of these carries the key and the fetcher and nothing else. `enabled`
 * stays at the call site, partly because useSuspenseQueries cannot take it, and
 * partly because where it matters it is load-bearing and deserves to be read
 * next to the screen's own conditions: a screen that wants nothing must be
 * DISABLED rather than resolve an empty array, because an empty array under
 * this shared key lands in the cache and blanks the roster for every other
 * screen reading it.
 */
export function applicationsQuery(cycleId: string | undefined) {
  return {
    queryKey: ['applications', cycleId] as const,
    queryFn: (): Promise<Application[]> => listApplications(cycleId!),
  }
}

/** The staff directory, for resolving reviewer ids to names. Cycle-independent. */
export function usersQuery() {
  return {
    queryKey: ['users'] as const,
    queryFn: (): Promise<User[]> => listUsers(),
  }
}

/**
 * Who has arrived for an in-person round. Read by check-in, the grading sheet
 * and the group screen — the three places open at once on a round day, which is
 * exactly when sharing one copy is worth most.
 *
 * Stage is in the key because the answer is per round: keyed by cycle alone,
 * walking from Coffee Chat to Group Showcase would show the wrong arrivals.
 */
export function attendanceQuery(cycleId: string | undefined, stage: Stage | null) {
  return {
    queryKey: ['attendance', cycleId, stage] as const,
    queryFn: (): Promise<AttendanceRecord[]> => listAttendance(cycleId!, stage!),
  }
}

/** The round's groups, read by the same three screens. Also per stage. */
export function groupsQuery(cycleId: string | undefined, stage: Stage | null) {
  return {
    queryKey: ['groups', cycleId, stage] as const,
    queryFn: (): Promise<PnmGroup[]> => listPnmGroups(cycleId!, stage!),
  }
}

/**
 * Every referral in a cycle. The roster reads it to mark rows, and the drawer
 * reads it to show one candidate's — and the drawer opens FROM the roster, so
 * before this it refetched the whole cycle's referrals on every open to filter
 * them down to one applicant client-side.
 */
export function referralsQuery(cycleId: string | undefined) {
  return {
    queryKey: ['referrals', cycleId] as const,
    queryFn: (): Promise<Referral[]> => listReferrals(cycleId!),
  }
}

/**
 * Bias-adjusted scores for one review round.
 *
 * Read per stage by the drawer, the ranked tables and deliberation. The RPC
 * behind it is staffRpc, so an admin and a member get the same rows and the
 * role does NOT belong in this key — but a caller that wants nothing still has
 * to disable rather than resolve [], or its empty answer becomes everyone's.
 *
 * Not to be confused with the roster's own aggregate, which fetches every
 * review round at once and shapes them differently.
 */
export function adjustedScoresQuery(cycleId: string | undefined, stage: Stage) {
  return {
    queryKey: ['adjusted-scores', cycleId, stage] as const,
    queryFn: (): Promise<AdjustedScore[]> => getAdjustedScores(cycleId!, stage),
  }
}
