import { apiGet, apiPost, apiPut } from '../lib/api'
import type {
  Application,
  DecisionStatus,
  EssayResponse,
  Review,
  Stage,
  VoteChoice,
} from '../types'
import type { RankingRow } from './scoring'

export interface DeliberationCandidate {
  application: Application
  ranking?: RankingRow
  meanScore: number | null
  lowScore: number | null
  highScore: number | null
  reviewsCount: number
  /** Flagged by an admin in this round's deliberation (#165). Absent = not. */
  flagged?: boolean
  /** When they were emailed this round's decision; null if they haven't been, or it has changed since. */
  notified_at?: string | null
  /** What they were emailed, if this round's decision is different now. */
  told_decision?: 'advancing' | 'rejected' | null
}

export interface DeliberationStageData {
  stage: Stage
  cycleId: string
  candidates: DeliberationCandidate[]
}

/**
 * The heavy, one-candidate-at-a-time payload for the Deliberation detail panel:
 * reviewer feedback, essay responses, and a signed resume link. Loaded lazily
 * when a candidate is selected so the cohort roster stays lightweight — see
 * getCandidateDeliberationDetail.
 */
export interface DeliberationCandidateDetail {
  reviews: (Review & { reviewer_name?: string })[]
  responses: EssayResponse[]
  resumeUrl: string | null
  nameBlockedResumeUrl: string | null
}

/** The signed-in staff member, for the audit trail's actor. */

/**
 * Maps any cycle/review stage to its cohort stage.
 * Final round shares cohort gate with group_showcase.
 */
export function toCohortStage(stage: Stage): Stage {
  if (stage === 'final_round') return 'group_showcase'
  return stage
}

/**
 * The deliberation roster for a round: every candidate at the cohort stage with
 * scores, rankings and headshots, from get_stage_deliberation_data via the
 * Worker (admin only). The browser's direct-read fallback is gone — the
 * function is always there.
 */
export async function getStageDeliberationData(
  cycleId: string,
  stage: Stage,
): Promise<DeliberationStageData> {
  const params = new URLSearchParams({ cycle_id: cycleId, stage: toCohortStage(stage) })
  return apiGet<DeliberationStageData>(`/api/deliberation/roster?${params}`)
}

/**
 * The heavy, one-candidate-at-a-time deliberation detail: reviewer feedback,
 * essay responses, and signed resume links. Called when a candidate is
 * selected so the cohort roster stays lightweight.
 */
export async function getCandidateDeliberationDetail(
  applicationId: string,
): Promise<DeliberationCandidateDetail> {
  return apiGet<DeliberationCandidateDetail>(`/api/deliberation/candidates/${applicationId}`)
}

/**
 * Flag or unflag a candidate for this round's deliberation (#165, admin only).
 * A flag warns in the bulk confirm dialog; it never blocks a decision.
 */
export async function setCandidateFlag(applicationId: string, stage: Stage, flagged: boolean): Promise<void> {
  await apiPut(`/api/deliberation/candidates/${applicationId}/flag`, { stage, flagged })
}

/** Candidates as the page has them, so a decision can't replace one it hasn't shown. */
export type SeenCandidate = Pick<DeliberationCandidate['application'], 'id' | 'stage' | 'status'>

const seenById = (seen: SeenCandidate[]) =>
  Object.fromEntries(seen.map(({ id, stage, status }) => [id, { stage, status }]))

/**
 * Advances a single candidate from `fromStage`, the round on screen, to the one
 * after it. A 409 if they are no longer as the page has them.
 */
export async function advanceCandidate(candidate: SeenCandidate, fromStage: Stage): Promise<void> {
  await apiPost(`/api/deliberation/candidates/${candidate.id}/advance`, {
    from_stage: toCohortStage(fromStage),
    seen: seenById([candidate]),
  })
}

/**
 * Advances everyone still in `fromStage`. Returns how many moved: anyone who has
 * changed since the page loaded, or withdrawn, is skipped.
 */
export async function batchAdvanceStage(
  candidates: SeenCandidate[],
  fromStage: Stage,
  targetStage: Stage,
): Promise<number> {
  if (candidates.length === 0) return 0

  const { changed } = (await apiPost('/api/deliberation/advance', {
    appIds: candidates.map((c) => c.id),
    seen: seenById(candidates),
    from_stage: toCohortStage(fromStage),
    targetStage: toCohortStage(targetStage),
  })) as { changed: number }
  return changed
}

/**
 * Decides candidates in `round`. Returns how many changed: anyone who has changed
 * since the page loaded, or withdrawn, is skipped. For one candidate that is a 409.
 */
export async function setCandidateStatus(
  candidates: SeenCandidate[],
  status: DecisionStatus,
  round: Stage,
): Promise<number> {
  if (candidates.length === 0) return 0

  const { changed } = (await apiPost('/api/deliberation/status', {
    appIds: candidates.map((c) => c.id),
    seen: seenById(candidates),
    round: toCohortStage(round),
    status,
  })) as { changed: number }
  return changed
}

/**
 * Puts a candidate back to undecided in `stage`. A 409 if they have withdrawn
 * and `restoreWithdrawn` is false, or if they are no longer as the page has them.
 */
export async function resetCandidateStageStatus(
  candidate: SeenCandidate,
  stage: Stage,
  restoreWithdrawn = false,
): Promise<void> {
  await apiPost('/api/deliberation/reset', {
    appId: candidate.id,
    seen: seenById([candidate]),
    stage: toCohortStage(stage),
    restore_withdrawn: restoreWithdrawn,
  })
}

export interface EmailCopy {
  subject: string
  html_body: string
  text_body?: string | null
}

export interface RoundEmailRequest {
  cycleId: string
  stage: Stage
  advancingAppIds: string[]
  rejectedAppIds: string[]
  /** Left out, the server uses the saved templates. */
  advancingTemplate?: EmailCopy
  rejectedTemplate?: EmailCopy
  skipAlreadyNotified: boolean
}

/** Why someone on the list gets no email. */
interface LeftOut {
  already_notified: number
  no_email: number
  /** Deleted, withdrawn, or decided differently since the page loaded. */
  changed: number
}

export interface RoundEmailResult extends LeftOut {
  sent: number
  errors: number
  /** Sent, but the record of it failed, so they would be emailed again. */
  unrecorded: number
}

export interface RoundEmailPreview extends LeftOut {
  to_send: number
  /** Of those, how many were emailed a different decision for this round before. */
  corrected: number
  /** The first email of each kind exactly as it would go out; null if there is none. */
  advancing: { to: string; subject: string; html: string } | null
  rejected: { to: string; subject: string; html: string } | null
}

const roundEmailBody = (r: RoundEmailRequest) => ({
  cycle_id: r.cycleId,
  stage: r.stage,
  advancing_app_ids: r.advancingAppIds,
  rejected_app_ids: r.rejectedAppIds,
  advancing_template_override: r.advancingTemplate,
  rejected_template_override: r.rejectedTemplate,
  skip_already_notified: r.skipAlreadyNotified,
})

export async function sendRoundEmails(request: RoundEmailRequest): Promise<RoundEmailResult> {
  return (await apiPost('/api/deliberation/notify-round', roundEmailBody(request))) as RoundEmailResult
}

/** What sendRoundEmails would do with the same request. Sends nothing. */
export async function previewRoundEmails(request: RoundEmailRequest): Promise<RoundEmailPreview> {
  return (await apiPost('/api/deliberation/notify-round/preview', roundEmailBody(request))) as RoundEmailPreview
}

export interface DeliberationVote {
  id: string
  cycle_id: string
  application_id: string
  user_id: string
  stage: Stage
  /** null once removed, or when only an old 1-5 vote was cast (#198). */
  vote: VoteChoice | null
  created_at: string
  updated_at: string
}

export interface DeliberationVoteTally {
  application_id: string
  yes_votes: number
  no_votes: number
}

/**
 * Cast or change the caller's own vote, or remove it with null. The Worker
 * records the signed-in user as the voter and takes the cycle from the
 * application.
 */
export async function castDeliberationVote(input: {
  applicationId: string
  stage: Stage
  vote: VoteChoice | null
}): Promise<DeliberationVote> {
  return apiPut<DeliberationVote>('/api/deliberation/votes', {
    application_id: input.applicationId,
    stage: input.stage,
    vote: input.vote,
  })
}

/** The caller's own votes in a cycle. */
export async function getMyDeliberationVotes(
  cycleId: string,
  _userId: string,
): Promise<DeliberationVote[]> {
  return apiGet<DeliberationVote[]>(`/api/deliberation/votes/mine?cycle_id=${encodeURIComponent(cycleId)}`)
}

/** Yes and No votes per candidate for one round. Candidates with none are left out. */
export async function getDeliberationVoteTally(
  cycleId: string,
  stage: Stage,
): Promise<DeliberationVoteTally[]> {
  const params = new URLSearchParams({ cycle_id: cycleId, stage })
  return apiGet<DeliberationVoteTally[]>(`/api/deliberation/votes/tally?${params}`)
}
