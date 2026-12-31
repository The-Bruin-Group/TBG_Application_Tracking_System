import { apiGet } from './api'
import { getMyApplication, listApplications, listUsers } from '../api/applications'
import { listAttendance, type AttendanceRecord } from '../api/attendance'
import { listGroupableApplicants, listGroupNotes, listMakeupApplicationIds, listPnmGroups, type PnmGroup, type PnmGroupMember } from '../api/groups'
import { getMySession, getSessionSchedule, type SessionStage } from '../api/sessions'
import { getBookedInterviews, getInterviewSchedule, getMyInterview } from '../api/interviews'
import { listReferrals } from '../api/referrals'
import { listRoundSignups, type RoundSignup } from '../api/roundSignups'
import { listDuplicates } from '../api/duplicates'
import { listTeam, type TeamRow } from '../api/team'
import type { QueryClient } from '@tanstack/react-query'
import { listGradingQueue, listReviewsForReviewer } from '../api/reviews'
import { listPairwiseQueue } from '../api/pairwise'
import {
  getAdjustedScores,
  getApplicationRankings,
  getApplicationScores,
  getRoundCategories,
  getRubricBands,
  type AdjustedScore,
  type ApplicationScore,
  type RankingRow,
  type RoundCategory,
  type RubricBandRow,
} from '../api/scoring'
import {
  getCandidateDeliberationDetail,
  getDeliberationVoteTally,
  getStageDeliberationData,
  toCohortStage,
  type DeliberationVoteTally,
  type DeliberationCandidateDetail,
  type DeliberationStageData,
} from '../api/deliberation'
import type { Application, Cycle, PairwiseComparisonQueueItem, Referral, Review, Role, Stage, User } from '../types'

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
 * How long the slow-changing reads stay fresh: the rubric and the staff
 * directory. They barely move during a round, so the app-wide 30s (main.tsx)
 * refetched them on almost every screen change for nothing.
 *
 * gcTime has to be raised with it. React Query drops an entry nobody is
 * watching after gcTime (5 min by default), and a dropped entry is fetched
 * again however fresh it was — so a 15-minute staleTime under a 5-minute gcTime
 * would mean 5 minutes in practice.
 *
 * The rubric has no edit path in the client; the staff directory is edited on
 * Team and Settings, which call invalidateStaff so an edit shows at once rather
 * than after the window.
 */
const SLOW_CHANGING = { staleTime: 15 * 60_000, gcTime: 30 * 60_000 } as const

/**
 * The read behind cyclesQuery. SessionContext starts it beside the profile, with
 * the session's own token, so a page doesn't wait for one and then the other.
 */
export function cyclesRead(userId: string | undefined, token?: string) {
  return {
    queryKey: ['cycles', userId] as const,
    queryFn: (): Promise<Cycle[]> => apiGet<Cycle[]>('/api/cycles', { token }),
  }
}

/**
 * Every cycle, with the round and phase each is in. Keyed on who is signed in,
 * so a profile refresh doesn't load them again.
 *
 * An admin moves the round while everyone else has the app open, and nothing
 * else tells their tabs, so everyone signed in checks once a minute (only while
 * the tab is visible) and on coming back to it.
 */
export function cyclesQuery(userId: string | undefined, role: Role | null | undefined) {
  return {
    ...cyclesRead(userId),
    refetchOnWindowFocus: true,
    refetchInterval: role ? 60_000 : (false as const),
  }
}

/**
 * The applicant's own application, for their status page. Kept as current as the
 * round is: a decision shows as soon as the round reaches Decision, and someone
 * waiting on one has this open. Keyed by the round too, so that when it moves the
 * page never pairs the new round with the application as it was in the old one.
 * Not cached once left, since the form may have changed it.
 */
export function myApplicationQuery(userId: string, cycle: Pick<Cycle, 'id' | 'current_stage'> | null | undefined) {
  return {
    queryKey: ['my-application', userId, cycle?.id, cycle?.current_stage] as const,
    queryFn: () => getMyApplication(cycle?.id),
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: 60_000,
  }
}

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

/** Applications in a cycle that look like the same person (admin, #178). */
export function duplicatesQuery(cycleId: string) {
  return {
    queryKey: ['duplicates', cycleId] as const,
    queryFn: () => listDuplicates(cycleId),
  }
}

/** The staff directory, for resolving reviewer ids to names. Cycle-independent. */
export function usersQuery() {
  return {
    queryKey: ['users'] as const,
    queryFn: (): Promise<User[]> => listUsers(),
    ...SLOW_CHANGING,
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

/** Who is in a round's make-up groups, for deliberation's badge and the missed list. */
export function makeupQuery(cycleId: string | undefined, stage: Stage) {
  return {
    queryKey: ['makeup', cycleId, stage] as const,
    queryFn: (): Promise<string[]> => listMakeupApplicationIds(cycleId!, stage),
  }
}

/**
 * Who is signed up for each round of a cycle. Read by both home screens and the
 * pairwise generator, whose default reviewers are the resume round's sign-ups.
 */
export function roundSignupsQuery(cycleId: string | undefined) {
  return {
    queryKey: ['round-signups', cycleId] as const,
    queryFn: (): Promise<RoundSignup[]> => listRoundSignups(cycleId!),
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

/**
 * Per-round rubric means for every candidate in a cycle (every round at once).
 * Read by the roster and the ranked tables.
 */
export function scoresQuery(cycleId: string | undefined) {
  return {
    queryKey: ['scores', cycleId] as const,
    queryFn: (): Promise<ApplicationScore[]> => getApplicationScores(cycleId!),
  }
}

/**
 * Bradley-Terry strength for the application round, across both pools. Read by
 * the roster and the pairwise generator.
 */
export function rankingsQuery(cycleId: string | undefined) {
  return {
    queryKey: ['rankings', cycleId] as const,
    queryFn: (): Promise<RankingRow[]> => getApplicationRankings(cycleId!),
  }
}

/**
 * The caller's grading queue for a round (optionally one group of it). Read by
 * the grading sheet and the member home's progress card.
 *
 * The server decides whose queue it is from the token, so the user and role are
 * in the key (rule 2). The group is in the key too, and a caller with no group
 * to show must DISABLE rather than resolve []: the null-group entry is the
 * member home's whole-round queue, and an empty answer written there would
 * zero its progress.
 */
export function gradingQueueQuery(
  cycleId: string | undefined,
  stage: Stage | null,
  userId: string,
  role: Role,
  groupId: string | null = null,
) {
  return {
    queryKey: ['grading-queue', cycleId, stage, userId, role, groupId] as const,
    queryFn: (): Promise<Application[]> => listGradingQueue(cycleId!, stage!, userId, role, groupId),
  }
}

/**
 * The caller's own reviews for one round. A save folds its returned row into
 * this entry (setQueryData) rather than refetching the round.
 */
export function myReviewsQuery(userId: string, stage: Stage | null) {
  return {
    queryKey: ['my-reviews', userId, stage] as const,
    queryFn: (): Promise<Review[]> => listReviewsForReviewer(userId, stage!),
  }
}

/** A round's rubric categories. Configured in the database, not from the app. */
export function roundCategoriesQuery(cycleId: string | undefined, stage: Stage | null) {
  return {
    queryKey: ['round-categories', cycleId, stage] as const,
    queryFn: (): Promise<RoundCategory[]> => getRoundCategories(cycleId!, stage!),
    ...SLOW_CHANGING,
  }
}

/** A round's rubric guidance bands. */
export function rubricBandsQuery(cycleId: string | undefined, stage: Stage | null) {
  return {
    queryKey: ['rubric-bands', cycleId, stage] as const,
    queryFn: (): Promise<RubricBandRow[]> => getRubricBands(cycleId!, stage!),
    ...SLOW_CHANGING,
  }
}

/**
 * The deliberation roster for a round (admin only). Every candidate at the
 * cohort stage, with scores and headshots — the heaviest read on that screen.
 *
 * Keyed on the cohort stage, which is what the fetcher actually sends.
 */
export function deliberationRosterQuery(cycleId: string | undefined, stage: Stage) {
  const cohortStage = toCohortStage(stage)
  return {
    queryKey: ['deliberation-roster', cycleId, cohortStage] as const,
    queryFn: (): Promise<DeliberationStageData> => getStageDeliberationData(cycleId!, cohortStage),
  }
}

/**
 * Yes and No votes per candidate for a round.
 *
 * Votes are cast from the applicant drawer, which invalidates this key by its
 * ['deliberation-vote-tally', cycleId] prefix.
 */
export function deliberationVoteTallyQuery(cycleId: string | undefined, stage: Stage) {
  return {
    queryKey: ['deliberation-vote-tally', cycleId, stage] as const,
    queryFn: (): Promise<DeliberationVoteTally[]> => getDeliberationVoteTally(cycleId!, stage),
  }
}

/** Interview times, bookings and who has yet to book (admin). */
export function interviewScheduleQuery(cycleId: string | undefined) {
  return {
    queryKey: ['interview-schedule', cycleId] as const,
    queryFn: () => getInterviewSchedule(cycleId!),
  }
}

/** Booked interviews and who is on them. Read by the pick-up page, member home and Grading. */
export function bookedInterviewsQuery(cycleId: string | undefined) {
  return {
    queryKey: ['booked-interviews', cycleId] as const,
    queryFn: () => getBookedInterviews(cycleId!),
  }
}

/** An applicant's own interview and the times still free. */
export function myInterviewQuery(cycleId: string | undefined, userId: string) {
  return {
    queryKey: ['my-interview', cycleId, userId] as const,
    queryFn: () => getMyInterview(cycleId!),
  }
}

/** A round's sessions, sign-ups and who has yet to pick (admin). */
export function sessionScheduleQuery(cycleId: string | undefined, stage: SessionStage | null) {
  return {
    queryKey: ['session-schedule', cycleId, stage] as const,
    queryFn: () => getSessionSchedule(cycleId!, stage!),
  }
}

/** An applicant's own session this round and the ones they could pick. */
export function mySessionQuery(cycleId: string | undefined, userId: string) {
  return {
    queryKey: ['my-session', cycleId, userId] as const,
    queryFn: () => getMySession(cycleId!),
  }
}

/** Notes on the showcase group a candidate is in. The server decides whose. */
export function groupNotesQuery(applicationId: string | null, userId: string | undefined) {
  return {
    queryKey: ['group-notes', applicationId, userId] as const,
    queryFn: () => listGroupNotes(applicationId!),
  }
}

/** One candidate's deliberation detail: reviews, essays, a signed resume link. */
export function deliberationDetailQuery(applicationId: string | null) {
  return {
    queryKey: ['deliberation-detail', applicationId] as const,
    queryFn: (): Promise<DeliberationCandidateDetail> => getCandidateDeliberationDetail(applicationId!),
  }
}

/**
 * A reviewer's pairwise comparison queue — every pair with both candidates'
 * essays and signed resume links, so the heaviest per-user read in the app.
 * Read by the Compare screen and the member home's progress card.
 *
 * The server decides whose queue it is from the token, so the user and role
 * are in the key; `filterReviewerId` is the admin's "show only mine" switch
 * (null = everyone's). A member's filter is ignored server-side, so members
 * should always pass their own id to land on one entry.
 *
 * A submission does not refetch this (Compare overlays it optimistically), but
 * it does mark the key stale so the next screen to mount reads it fresh.
 */
export function pairwiseQueueQuery(
  cycleId: string | undefined,
  userId: string,
  role: Role,
  filterReviewerId: string | null,
) {
  return {
    queryKey: ['pairwise-queue', cycleId, userId, role, filterReviewerId] as const,
    queryFn: (): Promise<PairwiseComparisonQueueItem[]> =>
      listPairwiseQueue(cycleId!, userId, role, filterReviewerId),
  }
}

/**
 * The club roster for a round: members, roles and review progress.
 *
 * Not SLOW_CHANGING, though names and roles are: each row's complete/assigned
 * count moves with every review saved, in every reviewer's browser, and
 * nothing here can invalidate on those. The app-wide 30s keeps it current.
 */
export function teamQuery(cycleId: string | undefined, stage: Stage | null) {
  return {
    queryKey: ['team', cycleId, stage] as const,
    queryFn: (): Promise<TeamRow[]> => listTeam(cycleId ?? null, stage),
  }
}

/**
 * After a role or name change. The staff directory and every cached team list
 * hold names and roles; marking them stale means the screen in use refetches
 * and the others do when next opened.
 */
export function invalidateStaff(queryClient: QueryClient): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: usersQuery().queryKey }),
    queryClient.invalidateQueries({ queryKey: ['team'] }),
  ])
}

/**
 * Everyone eligible for a group round, so the Groups screen can surface anyone
 * who sits in no group — usually a candidate advanced after the draw. Admin
 * only; members must leave it disabled.
 *
 * Advancing a candidate changes this list, so Deliberation invalidates it by
 * its ['groupable', cycleId] prefix along with the roster.
 */
export function groupableQuery(cycleId: string | undefined, stage: Stage | null) {
  return {
    queryKey: ['groupable', cycleId, stage] as const,
    queryFn: (): Promise<PnmGroupMember[]> => listGroupableApplicants(cycleId!, stage!),
  }
}
