import { supabase } from '../lib/supabase'
import type {
  Application,
  ApplicationStatus,
  EssayResponse,
  GpaType,
  HearAbout,
  InterviewSlot,
  Review,
  Stage,
  Standing,
} from '../types'
import { COHORT_STAGES } from '../types'
import { getApplicationRankings, type RankingRow } from './scoring'

export interface DeliberationCandidate {
  application: Application
  ranking?: RankingRow
  meanScore: number | null
  lowScore: number | null
  highScore: number | null
  reviewsCount: number
  reviews: (Review & { reviewer_name?: string })[]
  slots: InterviewSlot[]
  responses: EssayResponse[]
  resumeUrl: string | null
  nameBlockedResumeUrl: string | null
}

export interface DeliberationStageData {
  stage: Stage
  cycleId: string
  candidates: DeliberationCandidate[]
  targetClassSize: number
}

/** The signed-in staff member, for the audit trail's actor. */
async function currentActorId(): Promise<string | null> {
  const { data } = await supabase.auth.getUser()
  return data.user?.id ?? null
}

/** Record a stage or status change in the append-only audit log. */
async function logEvent(input: {
  applicationId: string
  fromStage?: string
  toStage?: string
  fromStatus?: string
  toStatus?: string
  note?: string
}): Promise<void> {
  try {
    const actorId = await currentActorId()
    await supabase.from('application_events').insert({
      application_id: input.applicationId,
      actor_id: actorId,
      from_stage: input.fromStage ?? null,
      to_stage: input.toStage ?? null,
      from_status: input.fromStatus ?? null,
      to_status: input.toStatus ?? null,
      note: input.note ?? null,
    })
  } catch (err) {
    console.warn('Non-fatal: failed to log deliberation event', err)
  }
}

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
      return rpcData as DeliberationStageData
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
      'id, applicant_id, full_name, first_name, middle_name, last_name, email, phone, grad_year, standing, pool, majors, minor, gpa, gpa_type, hear_about, stage, status, submitted_at',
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
    usersRes,
    reviewsRes,
    responsesRes,
    docsRes,
    slotsRes,
    assignmentsRes,
    scoresRes,
    rankingsRes,
  ] = await Promise.all([
    supabase.from('users').select('id, full_name'),
    supabase
      .from('reviews')
      .select('id, application_id, reviewer_id, stage, scores, note_fields, submitted_at')
      .in('application_id', appIds),
    supabase
      .from('application_responses')
      .select('application_id, answer, question:questions(id, prompt, position)')
      .in('application_id', appIds),
    supabase
      .from('documents')
      .select('application_id, kind, storage_path')
      .in('application_id', appIds),
    supabase
      .from('interview_slots')
      .select(
        'id, application_id, stage, scheduled_at, location, interview_slot_interviewers(users(full_name))',
      )
      .in('application_id', appIds),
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

  if (reviewsRes.error) throw new Error(reviewsRes.error.message)
  if (responsesRes.error) throw new Error(responsesRes.error.message)
  if (docsRes.error) throw new Error(docsRes.error.message)
  if (slotsRes.error) throw new Error(slotsRes.error.message)

  const userMap = new Map((usersRes.data ?? []).map((u) => [u.id, u.full_name]))

  const reviewsByApp = new Map<string, (Review & { reviewer_name?: string })[]>()
  for (const r of reviewsRes.data ?? []) {
    const list = reviewsByApp.get(r.application_id) ?? []
    list.push({
      id: r.id,
      application_id: r.application_id,
      reviewer_id: r.reviewer_id,
      reviewer_name: userMap.get(r.reviewer_id) ?? 'Reviewer',
      stage: r.stage as Stage,
      scores: (r.scores ?? {}) as Record<string, number | null>,
      note_fields: (r.note_fields ?? {}) as Record<string, string>,
      submitted_at: r.submitted_at,
    })
    reviewsByApp.set(r.application_id, list)
  }

  const rawResponsesByApp = new Map<string, Array<EssayResponse & { position?: number }>>()
  for (const resp of (responsesRes.data ?? []) as any[]) {
    const list = rawResponsesByApp.get(resp.application_id) ?? []
    list.push({
      prompt_id: resp.question.id,
      prompt: resp.question.prompt,
      answer: resp.answer,
      position: resp.question.position,
    })
    rawResponsesByApp.set(resp.application_id, list)
  }

  const responsesByApp = new Map<string, EssayResponse[]>()
  for (const [id, list] of rawResponsesByApp.entries()) {
    list.sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    responsesByApp.set(
      id,
      list.map(({ prompt_id, prompt, answer }) => ({ prompt_id, prompt, answer })),
    )
  }

  const docsByApp = new Map<string, { resume?: string; nameBlocked?: string }>()
  for (const d of docsRes.data ?? []) {
    const current = docsByApp.get(d.application_id) ?? {}
    if (d.kind === 'resume') current.resume = d.storage_path
    if (d.kind === 'name_blocked_resume') current.nameBlocked = d.storage_path
    docsByApp.set(d.application_id, current)
  }

  const slotsByApp = new Map<string, InterviewSlot[]>()
  for (const s of (slotsRes.data ?? []) as any[]) {
    const list = slotsByApp.get(s.application_id) ?? []
    list.push({
      id: s.id,
      application_id: s.application_id,
      stage: s.stage,
      scheduled_at: s.scheduled_at,
      location: s.location,
      interviewer_names: (s.interview_slot_interviewers ?? [])
        .map((i: any) => i.users?.full_name)
        .filter(Boolean),
    })
    slotsByApp.set(s.application_id, list)
  }

  const assignedByApp = new Map<string, string[]>()
  for (const a of assignmentsRes.data ?? []) {
    const list = assignedByApp.get(a.application_id) ?? []
    list.push(a.reviewer_id)
    assignedByApp.set(a.application_id, list)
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
    const docs = docsByApp.get(row.id) ?? {}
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
      stage: row.stage as Stage,
      status: row.status as ApplicationStatus,
      resume_url: docs.resume ?? '',
      name_blocked_resume_url: docs.nameBlocked ?? undefined,
      responses: responsesByApp.get(row.id) ?? [],
      assigned_reviewer_ids: assignedByApp.get(row.id) ?? [],
    }

    return {
      application,
      ranking: rankingByApp.get(row.id),
      meanScore,
      lowScore,
      highScore,
      reviewsCount,
      reviews: reviewsByApp.get(row.id) ?? [],
      slots: slotsByApp.get(row.id) ?? [],
      responses: responsesByApp.get(row.id) ?? [],
      resumeUrl: docs.resume ?? null,
      nameBlockedResumeUrl: docs.nameBlocked ?? null,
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

  return {
    stage: cohortStage,
    cycleId,
    candidates,
    targetClassSize: cycleData.target_class_size ?? 12,
  }
}

/**
 * Advances a single candidate to the next cohort stage.
 */
export async function advanceCandidate(applicationId: string): Promise<void> {
  const { data: current, error: readErr } = await supabase
    .from('applications')
    .select('stage, status')
    .eq('id', applicationId)
    .single()
  if (readErr) throw new Error(readErr.message)

  const currentCohortStage = toCohortStage(current.stage)
  const next = COHORT_STAGES[COHORT_STAGES.indexOf(currentCohortStage) + 1]
  if (!next) return

  // Try RPC first
  try {
    const { error: rpcErr } = await supabase.rpc('batch_advance_candidates', {
      p_app_ids: [applicationId],
      p_target_stage: next,
    })
    if (!rpcErr) return
  } catch (_err) {
    // Fall back to direct update
  }

  const { error } = await supabase
    .from('applications')
    .update({ stage: next, status: 'in_progress' })
    .eq('id', applicationId)
  if (error) throw new Error(error.message)

  await logEvent({
    applicationId,
    fromStage: current.stage,
    toStage: next,
    fromStatus: current.status,
    toStatus: 'in_progress',
    note: `Deliberation: Advanced to ${next}`,
  })
}

/**
 * Bulk advances multiple candidates to the target stage in an atomic transaction.
 */
export async function batchAdvanceStage(
  applicationIds: string[],
  targetStage: Stage,
): Promise<number> {
  if (applicationIds.length === 0) return 0

  const cohortTarget = toCohortStage(targetStage)

  // Try atomic PostgreSQL RPC first
  try {
    const { data: count, error: rpcErr } = await supabase.rpc(
      'batch_advance_candidates',
      {
        p_app_ids: applicationIds,
        p_target_stage: cohortTarget,
      },
    )
    if (!rpcErr && typeof count === 'number') {
      return count
    }
  } catch (_err) {
    // Fall back to direct updates
  }

  const { data: apps, error: readErr } = await supabase
    .from('applications')
    .select('id, stage, status')
    .in('id', applicationIds)
  if (readErr) throw new Error(readErr.message)

  const { error: updateErr } = await supabase
    .from('applications')
    .update({ stage: cohortTarget, status: 'in_progress' })
    .in('id', applicationIds)
  if (updateErr) throw new Error(updateErr.message)

  await Promise.all(
    (apps ?? []).map((app) =>
      logEvent({
        applicationId: app.id,
        fromStage: app.stage,
        toStage: cohortTarget,
        fromStatus: app.status,
        toStatus: 'in_progress',
        note: `Deliberation batch: Advanced to ${cohortTarget}`,
      }),
    ),
  )

  return applicationIds.length
}

/**
 * Sets status (e.g. accepted, rejected, in_progress) for a candidate.
 */
export async function setCandidateStatus(
  applicationId: string,
  status: ApplicationStatus,
  note?: string,
): Promise<void> {
  // Try atomic PostgreSQL RPC first
  try {
    const { error: rpcErr } = await supabase.rpc('batch_set_candidate_status', {
      p_app_ids: [applicationId],
      p_status: status,
      p_note: note ?? null,
    })
    if (!rpcErr) return
  } catch (_err) {
    // Fall back to direct update
  }

  const { data: current, error: readErr } = await supabase
    .from('applications')
    .select('stage, status')
    .eq('id', applicationId)
    .single()
  if (readErr) throw new Error(readErr.message)

  const decided = status === 'accepted' || status === 'rejected'
  const toStage = decided && current.stage === 'group_showcase' ? 'decision' : current.stage

  const { error } = await supabase
    .from('applications')
    .update({ status, stage: toStage })
    .eq('id', applicationId)
  if (error) throw new Error(error.message)

  await logEvent({
    applicationId,
    fromStage: current.stage,
    toStage,
    fromStatus: current.status,
    toStatus: status,
    note: note ?? `Deliberation: status set to ${status}`,
  })
}

/**
 * Bulk updates status for multiple candidates in an atomic transaction.
 */
export async function batchSetStatus(
  applicationIds: string[],
  status: ApplicationStatus,
  note?: string,
): Promise<number> {
  if (applicationIds.length === 0) return 0

  // Try atomic PostgreSQL RPC first
  try {
    const { data: count, error: rpcErr } = await supabase.rpc(
      'batch_set_candidate_status',
      {
        p_app_ids: applicationIds,
        p_status: status,
        p_note: note ?? null,
      },
    )
    if (!rpcErr && typeof count === 'number') {
      return count
    }
  } catch (_err) {
    // Fall back to direct updates
  }

  const { data: apps, error: readErr } = await supabase
    .from('applications')
    .select('id, stage, status')
    .in('id', applicationIds)
  if (readErr) throw new Error(readErr.message)

  const decided = status === 'accepted' || status === 'rejected'

  await Promise.all(
    (apps ?? []).map(async (app) => {
      const toStage = decided && app.stage === 'group_showcase' ? 'decision' : app.stage
      const { error: updateErr } = await supabase
        .from('applications')
        .update({ status, stage: toStage })
        .eq('id', app.id)
      if (updateErr) throw new Error(updateErr.message)

      await logEvent({
        applicationId: app.id,
        fromStage: app.stage,
        toStage,
        fromStatus: app.status,
        toStatus: status,
        note: note ?? `Deliberation batch: status set to ${status}`,
      })
    }),
  )

  return applicationIds.length
}

/**
 * Reverts a candidate's status back to in_progress at the specified stage.
 */
export async function resetCandidateStageStatus(
  applicationId: string,
  stage: Stage,
): Promise<void> {
  const cohortStage = toCohortStage(stage)

  // Try atomic PostgreSQL RPC first
  try {
    const { error: rpcErr } = await supabase.rpc('reset_candidate_stage_status', {
      p_app_id: applicationId,
      p_stage: cohortStage,
    })
    if (!rpcErr) return
  } catch (_err) {
    // Fall back to direct update
  }

  const { data: current, error: readErr } = await supabase
    .from('applications')
    .select('stage, status')
    .eq('id', applicationId)
    .single()
  if (readErr) throw new Error(readErr.message)

  const { error } = await supabase
    .from('applications')
    .update({ stage: cohortStage, status: 'in_progress' })
    .eq('id', applicationId)
  if (error) throw new Error(error.message)

  await logEvent({
    applicationId,
    fromStage: current.stage,
    toStage: cohortStage,
    fromStatus: current.status,
    toStatus: 'in_progress',
    note: `Deliberation: Reset to ${cohortStage} in_progress`,
  })
}
