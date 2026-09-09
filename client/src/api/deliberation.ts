import { supabase } from '../lib/supabase'
import { apiPost } from '../lib/api'
import type {
  Application,
  ApplicationStatus,
  EssayResponse,
  GpaType,
  HearAbout,
  Review,
  Stage,
  Standing,
} from '../types'
import { COHORT_STAGES } from '../types'
import { getApplicationRankings, type RankingRow } from './scoring'
import { getSignedDocumentUrls } from '../lib/documents'

export interface DeliberationCandidate {
  application: Application
  ranking?: RankingRow
  meanScore: number | null
  lowScore: number | null
  highScore: number | null
  reviewsCount: number
}

export interface DeliberationStageData {
  stage: Stage
  cycleId: string
  candidates: DeliberationCandidate[]
  targetClassSize: number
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
 * Fetches all candidate data, scores, reviews, essay responses, and rankings
 * for candidates currently at the specified cohort stage.
 *
 * Uses the high-performance PostgreSQL RPC get_stage_deliberation_data with
 * graceful fallback to client-side assembly.
 */
export async function getStageDeliberationData(
  cycleId: string,
  stage: Stage,
): Promise<DeliberationStageData> {
  const cohortStage = toCohortStage(stage)

  // 1. Try High-Performance Backend RPC (Single-query aggregation)
  try {
    const { data: rpcData, error: rpcErr } = await supabase.rpc(
      'get_stage_deliberation_data',
      {
        p_cycle: cycleId,
        p_stage: cohortStage,
      },
    )

    if (!rpcErr && rpcData && typeof rpcData === 'object') {
      return attachHeadshots(rpcData as DeliberationStageData)
    }
  } catch (_err) {
    // Fall back to client-side assembly if RPC not present in environment
  }

  // 2. Client-Side Assembly Fallback
  const { data: cycleData, error: cycleErr } = await supabase
    .from('cycles')
    .select('id, target_class_size')
    .eq('id', cycleId)
    .single()
  if (cycleErr) throw new Error(cycleErr.message)

  const cohortStageIndex = COHORT_STAGES.indexOf(cohortStage)
  const qualifyingStages =
    cohortStageIndex >= 0 ? COHORT_STAGES.slice(cohortStageIndex) : [cohortStage]

  const { data: appRows, error: appErr } = await supabase
    .from('applications')
    .select(
      'id, applicant_id, full_name, first_name, middle_name, last_name, email, phone, grad_year, standing, pool, majors, minor, gpa, gpa_type, hear_about, stage, status, submitted_at, decision_notified_at',
    )
    .eq('cycle_id', cycleId)
    .in('stage', qualifyingStages)
    .neq('status', 'withdrawn')
    .order('full_name')
  if (appErr) throw new Error(appErr.message)

  const rows = appRows ?? []
  const appIds = rows.map((r) => r.id)

  if (appIds.length === 0) {
    return {
      stage: cohortStage,
      cycleId,
      candidates: [],
      targetClassSize: cycleData.target_class_size ?? 12,
    }
  }

  const [
    assignmentsRes,
    scoresRes,
    rankingsRes,
  ] = await Promise.all([
    supabase
      .from('review_assignments')
      .select('application_id, reviewer_id')
      .in('application_id', appIds),
    supabase
      .from('application_scores')
      .select('application_id, stage, mean_score, low_score, high_score, complete_reviews')
      .eq('cycle_id', cycleId)
      .in('application_id', appIds),
    cohortStage === 'application'
      ? getApplicationRankings(cycleId)
      : Promise.resolve([] as RankingRow[]),
  ])

  // A Set, not an array: review_assignments is keyed by (application_id,
  // reviewer_id, stage), so a reviewer who carries across two rounds is two rows
  // and would otherwise appear twice. Same reason as listApplications.
  const assignedByApp = new Map<string, Set<string>>()
  for (const a of assignmentsRes.data ?? []) {
    const set = assignedByApp.get(a.application_id) ?? new Set<string>()
    set.add(a.reviewer_id)
    assignedByApp.set(a.application_id, set)
  }

  const scoresByApp = new Map<string, any[]>()
  for (const s of scoresRes.data ?? []) {
    const list = scoresByApp.get(s.application_id) ?? []
    list.push(s)
    scoresByApp.set(s.application_id, list)
  }

  const rankingByApp = new Map<string, RankingRow>()
  for (const rank of rankingsRes ?? []) {
    rankingByApp.set(rank.application_id, rank)
  }

  const candidates: DeliberationCandidate[] = rows.map((row) => {
    const appScores = scoresByApp.get(row.id) ?? []
    
    let meanScore: number | null = null
    let lowScore: number | null = null
    let highScore: number | null = null
    let reviewsCount = 0

    if (cohortStage === 'group_showcase') {
      const showcaseScores = appScores.filter(
        (s) => s.stage === 'group_showcase' || s.stage === 'final_round',
      )
      const validMeans = showcaseScores
        .map((s) => (s.mean_score !== null ? Number(s.mean_score) : null))
        .filter((n): n is number => n !== null)
      if (validMeans.length > 0) {
        meanScore = validMeans.reduce((a, b) => a + b, 0) / validMeans.length
      }
      const lows = showcaseScores
        .map((s) => (s.low_score !== null ? Number(s.low_score) : null))
        .filter((n): n is number => n !== null)
      if (lows.length > 0) lowScore = Math.min(...lows)
      const highs = showcaseScores
        .map((s) => (s.high_score !== null ? Number(s.high_score) : null))
        .filter((n): n is number => n !== null)
      if (highs.length > 0) highScore = Math.max(...highs)
      reviewsCount = showcaseScores.reduce((sum, s) => sum + (s.complete_reviews || 0), 0)
    } else {
      const match = appScores.find((s) => s.stage === cohortStage)
      if (match) {
        meanScore = match.mean_score !== null ? Number(match.mean_score) : null
        lowScore = match.low_score !== null ? Number(match.low_score) : null
        highScore = match.high_score !== null ? Number(match.high_score) : null
        reviewsCount = match.complete_reviews || 0
      }
    }

    const application: Application = {
      id: row.id,
      applicant_id: row.applicant_id,
      full_name: row.full_name,
      first_name: row.first_name,
      middle_name: row.middle_name ?? undefined,
      last_name: row.last_name,
      email: row.email,
      phone: row.phone ?? undefined,
      grad_year: row.grad_year,
      standing: row.standing as Standing,
      pool: row.pool,
      major: row.majors || 'Undeclared',
      majors: row.majors,
      minor: row.minor ?? undefined,
      gpa: Number(row.gpa),
      gpa_type: row.gpa_type as GpaType,
      hear_about: (row.hear_about ?? []) as HearAbout[],
      submitted_at: row.submitted_at,
      decision_notified_at: row.decision_notified_at,
      stage: row.stage as Stage,
      status: row.status as ApplicationStatus,
      // Essays, reviews, and resume links load lazily per candidate — the roster
      // deliberately omits them. See getCandidateDeliberationDetail.
      resume_url: '',
      responses: [],
      assigned_reviewer_ids: [...(assignedByApp.get(row.id) ?? [])],
    }

    return {
      application,
      ranking: rankingByApp.get(row.id),
      meanScore,
      lowScore,
      highScore,
      reviewsCount,
    }
  })

  if (cohortStage === 'application') {
    candidates.sort((a, b) => {
      const aScore = a.ranking?.score ?? -1
      const bScore = b.ranking?.score ?? -1
      if (aScore !== bScore) return bScore - aScore
      return a.application.full_name.localeCompare(b.application.full_name)
    })
  } else {
    candidates.sort((a, b) => {
      const aScore = a.meanScore ?? -1
      const bScore = b.meanScore ?? -1
      if (aScore !== bScore) return bScore - aScore
      return a.application.full_name.localeCompare(b.application.full_name)
    })
  }

  return attachHeadshots({
    stage: cohortStage,
    cycleId,
    candidates,
    targetClassSize: cycleData.target_class_size ?? 12,
  })
}

/**
 * Fills each candidate's `application.headshot_url` from the documents table in
 * one batch query. Runs after both the RPC and the fallback so the roster stays
 * lean (the RPC returns only a string per candidate here, not an image). The
 * Deliberation page decides whether to actually render the face, gating on the
 * cycle stage — see stageRevealsIdentity.
 */
async function attachHeadshots(data: DeliberationStageData): Promise<DeliberationStageData> {
  const appIds = data.candidates.map((c) => c.application.id)
  if (appIds.length === 0) return data

  const { data: docs } = await supabase
    .from('documents')
    .select('application_id, storage_path, sync_status')
    .eq('kind', 'headshot')
    .in('application_id', appIds)

  if (!docs || docs.length === 0) return data

  // Headshots are bucket objects, so the Avatar needs signed URLs — one batched
  // call for the roster. A row still importing has no object to sign yet and
  // falls through to initials.
  const ready = docs.filter((d) => d.storage_path && d.sync_status === 'ready')
  const signed = await getSignedDocumentUrls(ready.map((d) => d.storage_path))

  const byApp = new Map<string, string>()
  for (const d of ready) {
    const url = signed.get(d.storage_path)
    if (url) byApp.set(d.application_id, url)
  }

  for (const c of data.candidates) {
    c.application.headshot_url = byApp.get(c.application.id)
  }
  return data
}

/**
 * Loads the heavy, one-candidate-at-a-time deliberation detail: reviewer
 * feedback, essay responses, and a signed resume link. Called when a candidate
 * is selected so the cohort roster (getStageDeliberationData) stays lightweight.
 *
 * Resume storage paths are signed here — Postgres can't mint Storage signed
 * URLs, so the RPC (and the fallback) return raw paths that we sign client-side.
 */
export async function getCandidateDeliberationDetail(
  applicationId: string,
): Promise<DeliberationCandidateDetail> {
  // 1. High-performance RPC (single aggregation, admin-gated)
  try {
    const { data, error } = await supabase.rpc('get_candidate_deliberation_detail', {
      p_app: applicationId,
    })
    if (!error && data && typeof data === 'object') {
      const d = data as {
        reviews?: (Review & { reviewer_name?: string })[]
        responses?: EssayResponse[]
        resumePath?: string | null
        nameBlockedResumePath?: string | null
      }
      const [resumeUrl, nameBlockedResumeUrl] = await signResumePaths(
        d.resumePath,
        d.nameBlockedResumePath,
      )
      return {
        reviews: d.reviews ?? [],
        responses: d.responses ?? [],
        resumeUrl,
        nameBlockedResumeUrl,
      }
    }
  } catch (_err) {
    // Fall back to client-side assembly if RPC not present in environment
  }

  // 2. Client-side fallback
  const [reviewsRes, responsesRes, docsRes] = await Promise.all([
    supabase
      .from('reviews')
      .select('id, application_id, reviewer_id, stage, scores, note_fields, submitted_at')
      .eq('application_id', applicationId),
    supabase
      .from('application_responses')
      .select('answer, question:questions(id, prompt, position)')
      .eq('application_id', applicationId),
    supabase
      .from('documents')
      .select('kind, storage_path')
      .eq('application_id', applicationId),
  ])

  if (reviewsRes.error) throw new Error(reviewsRes.error.message)
  if (responsesRes.error) throw new Error(responsesRes.error.message)
  if (docsRes.error) throw new Error(docsRes.error.message)

  const reviewerIds = Array.from(
    new Set((reviewsRes.data ?? []).map((r) => r.reviewer_id)),
  )
  const nameById = new Map<string, string>()
  if (reviewerIds.length) {
    const { data: users } = await supabase
      .from('users')
      .select('id, full_name')
      .in('id', reviewerIds)
    for (const u of users ?? []) nameById.set(u.id, u.full_name)
  }

  const reviews = (reviewsRes.data ?? []).map((r) => ({
    id: r.id,
    application_id: r.application_id,
    reviewer_id: r.reviewer_id,
    reviewer_name: nameById.get(r.reviewer_id) ?? 'Reviewer',
    stage: r.stage as Stage,
    scores: (r.scores ?? {}) as Record<string, number | null>,
    note_fields: (r.note_fields ?? {}) as Record<string, string>,
    submitted_at: r.submitted_at,
  }))

  const responses: EssayResponse[] = (responsesRes.data ?? [])
    .map((r: any) => ({
      prompt_id: r.question.id as string,
      prompt: r.question.prompt as string,
      answer: r.answer as string,
      position: r.question.position as number,
    }))
    .sort((a, b) => a.position - b.position)
    .map(({ position: _position, ...rest }) => rest)

  const docsByKind = new Map((docsRes.data ?? []).map((d) => [d.kind, d.storage_path]))
  const [resumeUrl, nameBlockedResumeUrl] = await signResumePaths(
    docsByKind.get('resume'),
    docsByKind.get('name_blocked_resume'),
  )

  return { reviews, responses, resumeUrl, nameBlockedResumeUrl }
}

/** Mints Storage signed URLs for a candidate's resume paths (null-safe). */
async function signResumePaths(
  resumePath?: string | null,
  nameBlockedPath?: string | null,
): Promise<[string | null, string | null]> {
  const signedMap = await getSignedDocumentUrls([resumePath, nameBlockedPath])
  const resolve = (p?: string | null) => (p ? signedMap.get(p) ?? null : null)
  return [resolve(resumePath), resolve(nameBlockedPath)]
}

/**
 * Advances a single candidate to the next cohort stage.
 */
export async function advanceCandidate(applicationId: string): Promise<void> {
  const { data: current, error: readErr } = await supabase
    .from('applications')
    .select('stage')
    .eq('id', applicationId)
    .single()
  if (readErr) throw new Error(readErr.message)

  const currentCohortStage = toCohortStage(current.stage as Stage)
  const next = COHORT_STAGES[COHORT_STAGES.indexOf(currentCohortStage) + 1]
  if (!next) return

  await apiPost('/api/deliberation/advance', {
    appIds: [applicationId],
    targetStage: next,
  })
}

export async function batchAdvanceStage(
  applicationIds: string[],
  targetStage: Stage,
): Promise<number> {
  if (applicationIds.length === 0) return 0
  const cohortTarget = toCohortStage(targetStage)
  
  await apiPost('/api/deliberation/advance', {
    appIds: applicationIds,
    targetStage: cohortTarget,
  })
  return applicationIds.length
}

export async function setCandidateStatus(
  applicationId: string,
  status: ApplicationStatus,
  note?: string,
): Promise<void> {
  await apiPost('/api/deliberation/status', {
    appIds: [applicationId],
    status,
    note,
  })
}

export async function batchSetStatus(
  applicationIds: string[],
  status: ApplicationStatus,
  note?: string,
): Promise<number> {
  if (applicationIds.length === 0) return 0

  await apiPost('/api/deliberation/status', {
    appIds: applicationIds,
    status,
    note,
  })
  return applicationIds.length
}

export async function resetCandidateStageStatus(
  applicationId: string,
  stage: Stage,
): Promise<void> {
  const cohortStage = toCohortStage(stage)
  await apiPost('/api/deliberation/reset', {
    appId: applicationId,
    stage: cohortStage,
  })
}

export async function notifyCandidates(applicationIds: string[]): Promise<{ sent: number; skipped: number; errors: number }> {
  if (applicationIds.length === 0) return { sent: 0, skipped: 0, errors: 0 }
  
  return await apiPost('/api/deliberation/notify', {
    appIds: applicationIds,
  }) as { sent: number; skipped: number; errors: number }
}

export async function notifyRoundDecisions(payload: {
  cycleId?: string
  stage: Stage
  advancingAppIds: string[]
  rejectedAppIds: string[]
  advancingTemplateOverride?: { subject: string; html_body: string }
  rejectedTemplateOverride?: { subject: string; html_body: string }
  skipAlreadyNotified?: boolean
}): Promise<{ sent: number; skipped: number; errors: number }> {
  return (await apiPost('/api/deliberation/notify-round', {
    cycle_id: payload.cycleId,
    stage: payload.stage,
    advancing_app_ids: payload.advancingAppIds,
    rejected_app_ids: payload.rejectedAppIds,
    advancing_template_override: payload.advancingTemplateOverride,
    rejected_template_override: payload.rejectedTemplateOverride,
    skip_already_notified: payload.skipAlreadyNotified ?? true,
  })) as { sent: number; skipped: number; errors: number }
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

export async function castDeliberationVote(input: {
  cycleId: string
  applicationId: string
  userId: string
  stage: Stage
  score: number
}): Promise<DeliberationVote> {
  const { data, error } = await supabase
    .from('deliberation_votes')
    .upsert(
      {
        cycle_id: input.cycleId,
        application_id: input.applicationId,
        user_id: input.userId,
        stage: input.stage,
        score: input.score,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'application_id,user_id,stage' },
    )
    .select('*')
    .single()

  if (error) throw new Error(error.message)
  return data as DeliberationVote
}

export async function getMyDeliberationVotes(
  cycleId: string,
  userId: string,
): Promise<DeliberationVote[]> {
  const { data, error } = await supabase
    .from('deliberation_votes')
    .select('*')
    .eq('cycle_id', cycleId)
    .eq('user_id', userId)

  if (error) throw new Error(error.message)
  return (data ?? []) as DeliberationVote[]
}

export async function getDeliberationAdjustedScores(
  cycleId: string,
  stage: Stage,
): Promise<DeliberationAdjustedScore[]> {
  const { data, error } = await supabase.rpc('deliberation_scores_adjusted', {
    p_cycle: cycleId,
    p_stage: stage,
  })
  if (error) throw new Error(error.message)
  return ((data ?? []) as DeliberationAdjustedScore[]).map((r) => ({
    ...r,
    raw_mean: r.raw_mean !== null ? Number(r.raw_mean) : null,
    adjusted_mean: r.adjusted_mean !== null ? Number(r.adjusted_mean) : null,
    adjustment: r.adjustment !== null ? Number(r.adjustment) : null,
    low_score: r.low_score !== null ? Number(r.low_score) : null,
    high_score: r.high_score !== null ? Number(r.high_score) : null,
  }))
}

