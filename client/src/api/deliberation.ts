import { apiGet, apiPost, apiPut } from '../lib/api'
import type {
  Application,
  DecisionStatus,
  EssayResponse,
  Review,
  Stage,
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
  /** When they were emailed this round's decision; null if they haven't been. */
  notified_at?: string | null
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

/**
 * Advances a single candidate from `fromStage`, the round on screen, to the one
 * after it. A 409 if they are no longer in that round.
 */
export async function advanceCandidate(applicationId: string, fromStage: Stage): Promise<void> {
  await apiPost(`/api/deliberation/candidates/${applicationId}/advance`, { from_stage: toCohortStage(fromStage) })
}

/**
 * Advances everyone still in `fromStage`. Returns how many moved: anyone who has
 * already moved on, or withdrawn, is skipped.
 */
export async function batchAdvanceStage(
  applicationIds: string[],
  fromStage: Stage,
  targetStage: Stage,
): Promise<number> {
  if (applicationIds.length === 0) return 0

  const { changed } = (await apiPost('/api/deliberation/advance', {
    appIds: applicationIds,
    from_stage: toCohortStage(fromStage),
    targetStage: toCohortStage(targetStage),
  })) as { changed: number }
  return changed
}

/** Sets one candidate's decision. Throws if they have withdrawn, since nothing changes. */
export async function setCandidateStatus(
  applicationId: string,
  status: DecisionStatus,
  note?: string,
): Promise<void> {
  const changed = await batchSetStatus([applicationId], status, note)
  if (changed === 0) throw new Error('They have withdrawn.')
}

/** Returns how many decisions were set: anyone who has withdrawn is skipped. */
export async function batchSetStatus(
  applicationIds: string[],
  status: DecisionStatus,
  note?: string,
): Promise<number> {
  if (applicationIds.length === 0) return 0

  const { changed } = (await apiPost('/api/deliberation/status', {
    appIds: applicationIds,
    status,
    note,
  })) as { changed: number }
  return changed
}

/**
 * Puts a candidate back to undecided in `stage`. A 409 if they have withdrawn
 * and `restoreWithdrawn` is false.
 */
export async function resetCandidateStageStatus(
  applicationId: string,
  stage: Stage,
  restoreWithdrawn = false,
): Promise<void> {
  await apiPost('/api/deliberation/reset', {
    appId: applicationId,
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
  score: number
  created_at: string
  updated_at: string
}

export interface DeliberationAdjustedScore {
  application_id: string
  raw_mean: number | null
  adjusted_mean: number | null
  adjustment: number | null
  n_reviews: number
  low_score: number | null
  high_score: number | null
}

/**
 * Cast or change the caller's own vote. The Worker records the signed-in user
 * as the voter and takes the cycle from the application; `cycleId` and
 * `userId` are kept so call sites stay unchanged.
 */
export async function castDeliberationVote(input: {
  cycleId: string
  applicationId: string
  userId: string
  stage: Stage
  score: number
}): Promise<DeliberationVote> {
  return apiPut<DeliberationVote>('/api/deliberation/votes', {
    application_id: input.applicationId,
    stage: input.stage,
    score: input.score,
  })
}

/** The caller's own votes in a cycle. */
export async function getMyDeliberationVotes(
  cycleId: string,
  _userId: string,
): Promise<DeliberationVote[]> {
  return apiGet<DeliberationVote[]>(`/api/deliberation/votes/mine?cycle_id=${encodeURIComponent(cycleId)}`)
}

export async function getDeliberationAdjustedScores(
  cycleId: string,
  stage: Stage,
): Promise<DeliberationAdjustedScore[]> {
  const params = new URLSearchParams({ cycle_id: cycleId, stage })
  const data = await apiGet<DeliberationAdjustedScore[]>(`/api/deliberation/adjusted?${params}`)
  return data.map((r) => ({
    ...r,
    raw_mean: r.raw_mean !== null ? Number(r.raw_mean) : null,
    adjusted_mean: r.adjusted_mean !== null ? Number(r.adjusted_mean) : null,
    adjustment: r.adjustment !== null ? Number(r.adjustment) : null,
    low_score: r.low_score !== null ? Number(r.low_score) : null,
    high_score: r.high_score !== null ? Number(r.high_score) : null,
  }))
}

