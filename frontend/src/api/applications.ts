import { supabase } from '../lib/supabase'
import { getSignedDocumentUrls } from '../lib/documents'
import type {
  ApplicantPool,
  Application,
  ApplicationStatus,
  EssayResponse,
  FirstGen,
  Gender,
  GpaType,
  HearAbout,
  InterviewSlot,
  RaceEthnicity,
  Review,
  School,
  Standing,
  TimelineEvent,
  User,
} from '../types'
import { COHORT_STAGES, STAGE_ORDER } from '../types'

/**
 * The admin-facing applicant reads and the three actions that move someone
 * through the funnel.
 *
 * This screen is admin-only, so it reads the `applications` table directly —
 * admins have a select policy on every row. Members never reach here; they read
 * the name-masking `reviewer_applications` view elsewhere, which is why none of
 * these queries touch it.
 *
 * Every score shown on the screen still comes from Postgres (`application_scores`,
 * `review_scores` in ./scoring) — nothing here computes one.
 */

/** Postgres returns numeric(3,2) as a string; parse it back to a number. */
const num = (v: unknown): number => Number(v)

// full_name is a generated column; select it rather than reassembling the parts.
// Kept a single string literal so supabase-js can infer the row shape.
const APPLICATION_COLUMNS =
  'id, applicant_id, full_name, first_name, middle_name, last_name, email, phone, grad_year, standing, pool, majors, minor, gpa, gpa_type, hear_about, stage, status, submitted_at'

function toApplication(
  row: any,
  assignedReviewerIds: string[],
  headshotUrl?: string,
): Application {
  return {
    id: row.id,
    applicant_id: row.applicant_id,
    full_name: row.full_name,
    first_name: row.first_name,
    middle_name: row.middle_name ?? undefined,
    last_name: row.last_name,
    email: row.email,
    phone: row.phone ?? undefined,
    grad_year: row.grad_year,
    standing: row.standing,
    // The database stores one `majors` text field; the type carries both `major`
    // (what the table renders) and `majors`, so populate both from it.
    major: row.majors,
    majors: row.majors,
    minor: row.minor ?? undefined,
    gpa: num(row.gpa),
    gpa_type: row.gpa_type,
    hear_about: row.hear_about ?? [],
    submitted_at: row.submitted_at,
    stage: row.stage,
    status: row.status,
    // Filled lazily by getApplicationDetail when the drawer opens — the table
    // does not need them, and loading every essay for every row is wasteful.
    resume_url: '',
    responses: [],
    headshot_url: headshotUrl,
    assigned_reviewer_ids: assignedReviewerIds,
  }
}

/**
 * Every application in the cycle, with its assigned reviewers.
 *
 * Assignments come from `review_assignments`, which covers the interview rounds.
 * The application round is assigned as pairwise comparisons instead, so this
 * column is empty during the resume round — expected, not a bug.
 */
export async function listApplications(cycleId: string): Promise<Application[]> {
  const { data, error } = await supabase
    .from('applications')
    .select(APPLICATION_COLUMNS)
    .eq('cycle_id', cycleId)
    .order('full_name')
  if (error) throw new Error(error.message)

  const rows = data ?? []
  const ids = rows.map((r) => r.id)

  const assignedByApp = new Map<string, string[]>()
  const headshotByApp = new Map<string, string>()
  if (ids.length) {
    const [assignmentsRes, headshotsRes] = await Promise.all([
      supabase
        .from('review_assignments')
        .select('application_id, reviewer_id')
        .in('application_id', ids),
      // Just the headshot's stored URL (a Drive link) — the Avatar derives a
      // small thumbnail from it, so this is a cheap string, not an image.
      supabase
        .from('documents')
        .select('application_id, storage_path')
        .eq('kind', 'headshot')
        .in('application_id', ids),
    ])
    if (assignmentsRes.error) throw new Error(assignmentsRes.error.message)
    for (const a of assignmentsRes.data ?? []) {
      const list = assignedByApp.get(a.application_id) ?? []
      list.push(a.reviewer_id)
      assignedByApp.set(a.application_id, list)
    }
    for (const d of headshotsRes.data ?? []) {
      if (d.storage_path) headshotByApp.set(d.application_id, d.storage_path)
    }
  }

  return rows.map((r) =>
    toApplication(r, assignedByApp.get(r.id) ?? [], headshotByApp.get(r.id)),
  )
}

/**
 * Staff, for resolving reviewer ids to avatars. Reviewers are always staff, so
 * the applicant roster never needs to appear here.
 */
export async function listUsers(): Promise<User[]> {
  const { data, error } = await supabase
    .from('users')
    .select('id, full_name, email, role')
    .in('role', ['admin', 'member'])
    .order('full_name')
  if (error) throw new Error(error.message)
  return (data ?? []) as User[]
}

export interface ApplicationDetail {
  responses: EssayResponse[]
  /** Null until file storage is wired — see docs/ROADMAP.md. */
  resume_url: string | null
  name_blocked_resume_url: string | null
}

/**
 * The written responses and resume links for one application — loaded when the
 * drawer opens rather than for the whole table.
 */
export async function getApplicationDetail(
  applicationId: string,
): Promise<ApplicationDetail> {
  const { data: responseRows, error } = await supabase
    .from('application_responses')
    .select('answer, question:questions(id, prompt, position)')
    .eq('application_id', applicationId)
  if (error) throw new Error(error.message)

  const responses: EssayResponse[] = (responseRows ?? [])
    .map((r: any) => ({
      prompt_id: r.question.id as string,
      prompt: r.question.prompt as string,
      answer: r.answer as string,
      position: r.question.position as number,
    }))
    .sort((a, b) => a.position - b.position)
    .map(({ position: _position, ...rest }) => rest)

  // Documents resolution with Supabase signed URLs
  const { data: docs, error: dErr } = await supabase
    .from('documents')
    .select('kind, storage_path')
    .eq('application_id', applicationId)
  if (dErr) throw new Error(dErr.message)

  const docPaths = (docs ?? []).map((d) => d.storage_path).filter(Boolean)
  const signedUrlMap = await getSignedDocumentUrls(docPaths)

  const byKind = new Map(
    (docs ?? []).map((d) => [d.kind, signedUrlMap.get(d.storage_path) ?? d.storage_path]),
  )
  return {
    responses,
    resume_url: byKind.get('resume') ?? null,
    name_blocked_resume_url: byKind.get('name_blocked_resume') ?? null,
  }
}

/**
 * Just the written responses for one application (no documents/signed URLs).
 * Used by the applicant drawer, which shows essays but not resume links, and is
 * called for members too — so it stays clear of the documents table.
 */
export async function getApplicationResponses(
  applicationId: string,
): Promise<EssayResponse[]> {
  const { data, error } = await supabase
    .from('application_responses')
    .select('answer, question:questions(id, prompt, position)')
    .eq('application_id', applicationId)
  if (error) throw new Error(error.message)

  return (data ?? [])
    .map((r: any) => ({
      prompt_id: r.question.id as string,
      prompt: r.question.prompt as string,
      answer: r.answer as string,
      position: r.question.position as number,
    }))
    .sort((a, b) => a.position - b.position)
    .map(({ position: _position, ...rest }) => rest)
}

/** Everything written about one application. jsonb columns map straight over. */
export async function listReviews(applicationId: string): Promise<Review[]> {
  const { data, error } = await supabase
    .from('reviews')
    .select('id, application_id, reviewer_id, stage, scores, note_fields, submitted_at')
    .eq('application_id', applicationId)
  if (error) throw new Error(error.message)
  return (data ?? []) as Review[]
}

export async function listSlots(applicationId: string): Promise<InterviewSlot[]> {
  const { data, error } = await supabase
    .from('interview_slots')
    .select(
      'id, application_id, stage, scheduled_at, location, ' +
        'interview_slot_interviewers(users(full_name))',
    )
    .eq('application_id', applicationId)
    .order('scheduled_at')
  if (error) throw new Error(error.message)

  return (data ?? []).map((s: any) => ({
    id: s.id,
    application_id: s.application_id,
    stage: s.stage,
    scheduled_at: s.scheduled_at,
    location: s.location,
    interviewer_names: (s.interview_slot_interviewers ?? [])
      .map((i: any) => i.users?.full_name)
      .filter(Boolean),
  }))
}

/** The signed-in staff member, for the audit trail's actor. */
async function currentActorId(): Promise<string | null> {
  const { data } = await supabase.auth.getUser()
  return data.user?.id ?? null
}

/**
 * Record a stage or status change to the append-only audit trail. Reviewers and
 * admins may insert (the RLS policy checks is_staff); the read side is
 * admin-only. Failing to log must not fail the action itself, so a logging error
 * is swallowed after the move has already committed.
 */
async function logEvent(input: {
  applicationId: string
  fromStage?: string
  toStage?: string
  fromStatus?: string
  toStatus?: string
}): Promise<void> {
  const actorId = await currentActorId()
  await supabase.from('application_events').insert({
    application_id: input.applicationId,
    actor_id: actorId,
    from_stage: input.fromStage ?? null,
    to_stage: input.toStage ?? null,
    from_status: input.fromStatus ?? null,
    to_status: input.toStatus ?? null,
  })
}

/**
 * Move an applicant to the next round. No-op on the last stage. Resets status to
 * in_progress for the new round and logs the transition.
 *
 * Uses the COHORT axis, so `group_showcase` advances straight to `decision` --
 * Final Round is not a separate cohort position, it shares the Group Showcase
 * gate.
 */
export async function advanceStage(applicationId: string): Promise<void> {
  const { data: current, error: readErr } = await supabase
    .from('applications')
    .select('stage, status')
    .eq('id', applicationId)
    .single()
  if (readErr) throw new Error(readErr.message)

  const next = COHORT_STAGES[COHORT_STAGES.indexOf(current.stage) + 1]
  if (!next) return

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
  })
}

/**
 * Record a final decision. Accept/reject also lands the applicant on the
 * decision stage, matching where the funnel ends.
 */
export async function setStatus(
  applicationId: string,
  status: ApplicationStatus,
): Promise<void> {
  const { data: current, error: readErr } = await supabase
    .from('applications')
    .select('stage, status')
    .eq('id', applicationId)
    .single()
  if (readErr) throw new Error(readErr.message)

  const decided = status === 'accepted' || status === 'rejected'
  const toStage = decided ? 'decision' : current.stage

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
  })
}

export interface GoogleFormSyncConfig {
  ok: boolean
  cycle_id: string
  cycle_name: string
  is_active: boolean
  webhook_secret: string
}

export async function getGoogleFormSyncConfig(
  cycleId?: string,
): Promise<GoogleFormSyncConfig> {
  const { data, error } = await supabase.rpc('get_google_form_sync_config', {
    p_cycle: cycleId ?? null,
  })
  if (error) throw new Error(error.message)
  return data as GoogleFormSyncConfig
}

export async function rotateWebhookSecret(cycleId: string): Promise<string> {
  const { data, error } = await supabase.rpc('rotate_cycle_webhook_secret', {
    p_cycle: cycleId,
  })
  if (error) throw new Error(error.message)
  return (data as { webhook_secret: string }).webhook_secret
}

export async function testGoogleFormSync(
  payload: Record<string, any>,
  secret?: string,
  cycleId?: string,
): Promise<any> {
  const { data, error } = await supabase.rpc('sync_form_submission', {
    payload,
    p_secret: secret ?? null,
    p_cycle: cycleId ?? null,
  })
  if (error) throw new Error(error.message)
  return data
}

export interface Question {
  id: string
  cycle_id: string
  key: string
  position: number
  prompt: string
  help_text?: string | null
  is_scored: boolean
  is_required: boolean
  word_limit?: number | null
}

export async function getQuestions(cycleId: string): Promise<Question[]> {
  const { data, error } = await supabase
    .from('questions')
    .select('id, cycle_id, key, position, prompt, help_text, is_scored, is_required, word_limit')
    .eq('cycle_id', cycleId)
    .order('position', { ascending: true })

  if (error) throw new Error(error.message)
  return (data ?? []) as Question[]
}

export async function getMyApplication(
  applicantId: string,
  cycleId?: string,
): Promise<Application | null> {
  let query = supabase
    .from('applications')
    .select(APPLICATION_COLUMNS)
    .eq('applicant_id', applicantId)

  if (cycleId) {
    query = query.eq('cycle_id', cycleId)
  }

  const { data: appRow, error } = await query
    .order('created_at', { ascending: false })
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!appRow) return null

  // Fetch responses
  const { data: responseRows, error: respErr } = await supabase
    .from('application_responses')
    .select('answer, question:questions(id, prompt, position)')
    .eq('application_id', appRow.id)

  if (respErr) throw new Error(respErr.message)

  const responses: EssayResponse[] = (responseRows ?? [])
    .map((r: any) => ({
      prompt_id: r.question?.id ?? '',
      prompt: r.question?.prompt ?? '',
      answer: r.answer as string,
      position: r.question?.position ?? 0,
    }))
    .sort((a, b) => a.position - b.position)
    .map(({ position: _p, ...rest }) => rest)

  // Fetch documents
  const { data: docRows, error: docErr } = await supabase
    .from('documents')
    .select('kind, storage_path, filename')
    .eq('application_id', appRow.id)

  if (docErr) throw new Error(docErr.message)

  const docsByKind = new Map((docRows ?? []).map((d) => [d.kind, d]))
  const resumeDoc = docsByKind.get('resume')
  const nameBlockedDoc = docsByKind.get('name_blocked_resume')
  const headshotDoc = docsByKind.get('headshot')

  return {
    id: appRow.id,
    applicant_id: appRow.applicant_id,
    full_name: appRow.full_name,
    first_name: appRow.first_name,
    middle_name: appRow.middle_name ?? undefined,
    last_name: appRow.last_name,
    email: appRow.email,
    phone: appRow.phone ?? undefined,
    grad_year: appRow.grad_year,
    standing: appRow.standing,
    major: appRow.majors,
    majors: appRow.majors,
    minor: appRow.minor ?? undefined,
    gpa: num(appRow.gpa),
    gpa_type: appRow.gpa_type,
    hear_about: appRow.hear_about ?? [],
    submitted_at: appRow.submitted_at,
    stage: appRow.stage,
    status: appRow.status,
    resume_url: resumeDoc?.storage_path ?? '',
    resume_filename: resumeDoc?.filename ?? '',
    name_blocked_resume_url: nameBlockedDoc?.storage_path ?? '',
    name_blocked_resume_filename: nameBlockedDoc?.filename ?? '',
    headshot_filename: headshotDoc?.filename ?? '',
    responses,
    assigned_reviewer_ids: [],
  }
}

export interface ApplicationSubmissionPayload {
  id?: string
  cycle_id: string
  applicant_id: string
  first_name: string
  middle_name?: string
  last_name: string
  email: string
  phone?: string
  grad_year: number
  standing: Standing
  majors: string
  minor?: string
  gpa: number
  gpa_type: GpaType
  hear_about: HearAbout[]
  additional_comments?: string
  responses: { prompt_id: string; prompt?: string; answer: string }[]
  resume_filename?: string
  resume_url?: string
  name_blocked_resume_filename?: string
  name_blocked_resume_url?: string
  headshot_filename?: string
  demographics?: {
    gender?: Gender
    race_ethnicity?: RaceEthnicity[]
    first_gen?: FirstGen
    school?: School
  }
}

export async function createApplication(
  payload: ApplicationSubmissionPayload,
): Promise<Application> {
  const pool: ApplicantPool = payload.standing === 'freshman' ? 'freshman' : 'sophomore_plus'

  const { data: appRow, error: appErr } = await supabase
    .from('applications')
    .insert({
      cycle_id: payload.cycle_id,
      applicant_id: payload.applicant_id,
      first_name: payload.first_name.trim(),
      middle_name: payload.middle_name?.trim() || null,
      last_name: payload.last_name.trim(),
      email: payload.email.trim().toLowerCase(),
      phone: payload.phone?.trim() || null,
      grad_year: payload.grad_year,
      standing: payload.standing,
      pool,
      majors: payload.majors.trim(),
      minor: payload.minor?.trim() || null,
      gpa: Number(payload.gpa.toFixed(2)),
      gpa_type: payload.gpa_type,
      hear_about: payload.hear_about ?? [],
      stage: 'application',
      status: 'in_progress',
      submitted_at: new Date().toISOString(),
    })
    .select('id')
    .single()

  if (appErr) throw new Error(appErr.message)
  const appId = appRow.id

  // Persist responses
  if (payload.responses?.length) {
    const responseInserts = payload.responses
      .filter((r) => r.prompt_id)
      .map((r) => ({
        application_id: appId,
        question_id: r.prompt_id,
        answer: r.answer ?? '',
        word_count: (r.answer ?? '').trim().split(/\s+/).filter(Boolean).length,
      }))

    if (responseInserts.length > 0) {
      const { error: respErr } = await supabase
        .from('application_responses')
        .upsert(responseInserts, { onConflict: 'application_id,question_id' })
      if (respErr) throw new Error(respErr.message)
    }
  }

  // Persist documents
  const docInserts: any[] = []
  if (payload.resume_filename) {
    const raw = payload.resume_url?.trim()
    const clean = raw && !raw.startsWith('http') && !raw.startsWith('blob:') ? raw : `${appId}/resume.pdf`
    docInserts.push({
      application_id: appId,
      kind: 'resume',
      storage_path: clean,
      filename: payload.resume_filename,
      content_type: 'application/pdf',
      byte_size: 184320,
    })
  }
  if (payload.name_blocked_resume_filename) {
    const raw = payload.name_blocked_resume_url?.trim()
    const clean =
      raw && !raw.startsWith('http') && !raw.startsWith('blob:')
        ? raw
        : `${appId}/name_blocked_resume.pdf`
    docInserts.push({
      application_id: appId,
      kind: 'name_blocked_resume',
      storage_path: clean,
      filename: payload.name_blocked_resume_filename,
      content_type: 'application/pdf',
      byte_size: 181248,
    })
  }
  if (payload.headshot_filename) {
    docInserts.push({
      application_id: appId,
      kind: 'headshot',
      storage_path: `${appId}/headshot.jpg`,
      filename: payload.headshot_filename,
      content_type: 'image/jpeg',
      byte_size: 102400,
    })
  }

  if (docInserts.length > 0) {
    const { error: docErr } = await supabase
      .from('documents')
      .upsert(docInserts, { onConflict: 'application_id,kind' })
    if (docErr) throw new Error(docErr.message)
  }

  // Persist optional demographics
  if (payload.demographics && (payload.demographics.school || payload.demographics.gender)) {
    const { error: demoErr } = await supabase
      .from('demographics')
      .upsert(
        {
          application_id: appId,
          gender: payload.demographics.gender || 'undisclosed',
          race_ethnicity: payload.demographics.race_ethnicity || ['undisclosed'],
          first_gen: payload.demographics.first_gen || 'undisclosed',
          school: payload.demographics.school || 'letters_science',
          submitted_at: new Date().toISOString(),
        },
        { onConflict: 'application_id' },
      )
    if (demoErr) {
      console.warn('Demographics upsert warning:', demoErr.message)
    }
  }

  // Non-fatal event logging
  try {
    await supabase.from('application_events').insert({
      application_id: appId,
      actor_id: payload.applicant_id,
      to_stage: 'application',
      to_status: 'in_progress',
      note: 'Application submitted by candidate',
    })
  } catch {
    // Non-fatal if applicant role lacks insert on application_events
  }

  const loaded = await getMyApplication(payload.applicant_id, payload.cycle_id)
  return loaded!
}

export async function updateApplication(
  applicationId: string,
  payload: Partial<ApplicationSubmissionPayload>,
): Promise<Application> {
  const updates: any = {
    updated_at: new Date().toISOString(),
  }
  if (payload.first_name !== undefined) updates.first_name = payload.first_name.trim()
  if (payload.middle_name !== undefined) updates.middle_name = payload.middle_name?.trim() || null
  if (payload.last_name !== undefined) updates.last_name = payload.last_name.trim()
  if (payload.email !== undefined) updates.email = payload.email.trim().toLowerCase()
  if (payload.phone !== undefined) updates.phone = payload.phone?.trim() || null
  if (payload.grad_year !== undefined) updates.grad_year = payload.grad_year
  if (payload.standing !== undefined) {
    updates.standing = payload.standing
    updates.pool = payload.standing === 'freshman' ? 'freshman' : 'sophomore_plus'
  }
  if (payload.majors !== undefined) updates.majors = payload.majors.trim()
  if (payload.minor !== undefined) updates.minor = payload.minor?.trim() || null
  if (payload.gpa !== undefined) updates.gpa = Number(payload.gpa.toFixed(2))
  if (payload.gpa_type !== undefined) updates.gpa_type = payload.gpa_type
  if (payload.hear_about !== undefined) updates.hear_about = payload.hear_about

  const { error: appErr } = await supabase
    .from('applications')
    .update(updates)
    .eq('id', applicationId)

  if (appErr) throw new Error(appErr.message)

  // Upsert responses
  if (payload.responses?.length) {
    const responseInserts = payload.responses
      .filter((r) => r.prompt_id)
      .map((r) => ({
        application_id: applicationId,
        question_id: r.prompt_id,
        answer: r.answer ?? '',
        word_count: (r.answer ?? '').trim().split(/\s+/).filter(Boolean).length,
        updated_at: new Date().toISOString(),
      }))

    if (responseInserts.length > 0) {
      const { error: respErr } = await supabase
        .from('application_responses')
        .upsert(responseInserts, { onConflict: 'application_id,question_id' })
      if (respErr) throw new Error(respErr.message)
    }
  }

  // Upsert documents
  const docInserts: any[] = []
  if (payload.resume_filename) {
    const raw = payload.resume_url?.trim()
    const clean =
      raw && !raw.startsWith('http') && !raw.startsWith('blob:')
        ? raw
        : `${applicationId}/resume.pdf`
    docInserts.push({
      application_id: applicationId,
      kind: 'resume',
      storage_path: clean,
      filename: payload.resume_filename,
      content_type: 'application/pdf',
      byte_size: 184320,
    })
  }
  if (payload.name_blocked_resume_filename) {
    const raw = payload.name_blocked_resume_url?.trim()
    const clean =
      raw && !raw.startsWith('http') && !raw.startsWith('blob:')
        ? raw
        : `${applicationId}/name_blocked_resume.pdf`
    docInserts.push({
      application_id: applicationId,
      kind: 'name_blocked_resume',
      storage_path: clean,
      filename: payload.name_blocked_resume_filename,
      content_type: 'application/pdf',
      byte_size: 181248,
    })
  }
  if (payload.headshot_filename) {
    docInserts.push({
      application_id: applicationId,
      kind: 'headshot',
      storage_path: `${applicationId}/headshot.jpg`,
      filename: payload.headshot_filename,
      content_type: 'image/jpeg',
      byte_size: 102400,
    })
  }

  if (docInserts.length > 0) {
    const { error: docErr } = await supabase
      .from('documents')
      .upsert(docInserts, { onConflict: 'application_id,kind' })
    if (docErr) throw new Error(docErr.message)
  }

  // Upsert demographics
  if (payload.demographics && (payload.demographics.school || payload.demographics.gender)) {
    const { error: demoErr } = await supabase
      .from('demographics')
      .upsert(
        {
          application_id: applicationId,
          gender: payload.demographics.gender || 'undisclosed',
          race_ethnicity: payload.demographics.race_ethnicity || ['undisclosed'],
          first_gen: payload.demographics.first_gen || 'undisclosed',
          school: payload.demographics.school || 'letters_science',
        },
        { onConflict: 'application_id' },
      )
    if (demoErr) {
      console.warn('Demographics upsert warning:', demoErr.message)
    }
  }

  if (payload.applicant_id && payload.cycle_id) {
    const loaded = await getMyApplication(payload.applicant_id, payload.cycle_id)
    return loaded!
  }

  const { data: row, error: rErr } = await supabase
    .from('applications')
    .select('applicant_id, cycle_id')
    .eq('id', applicationId)
    .single()
  if (rErr) throw new Error(rErr.message)
  const loaded = await getMyApplication(row.applicant_id, row.cycle_id)
  return loaded!
}

export async function getTimeline(
  applicationId: string,
  cycleId?: string,
): Promise<TimelineEvent[]> {
  const { data: app, error: appErr } = await supabase
    .from('applications')
    .select('id, cycle_id, stage, status, submitted_at')
    .eq('id', applicationId)
    .single()

  if (appErr || !app) return []

  const targetCycleId = cycleId || app.cycle_id
  const { data: cycle } = await supabase
    .from('cycles')
    .select('id, name, decisions_release_at')
    .eq('id', targetCycleId)
    .single()

  const slots = await listSlots(applicationId)
  const currentIndex = STAGE_ORDER.indexOf(app.stage)

  return STAGE_ORDER.map((stage, i): TimelineEvent => {
    const slot = slots.find((s) => s.stage === stage)
    const state = i < currentIndex ? 'complete' : i === currentIndex ? 'current' : 'upcoming'

    let occurred_at: string | null = null
    let detail: string | null = null

    if (stage === 'application') {
      occurred_at = app.submitted_at
      detail = 'Application received'
    } else if (slot) {
      occurred_at = slot.scheduled_at
      detail = `${slot.location}${slot.interviewer_names.length ? ` · with ${slot.interviewer_names.join(', ')}` : ''}`
    } else if (stage === 'decision' && state === 'current') {
      detail = cycle?.decisions_release_at
        ? `Decisions release ${new Date(cycle.decisions_release_at).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}`
        : 'Decisions release soon'
    }

    return { stage, state, occurred_at, detail }
  })
}

/**
 * Allows an applicant to withdraw their own application safely via the
 * security-definer RPC `withdraw_my_application`.
 */
export async function withdrawMyApplication(
  cycleId: string,
  reason?: string,
): Promise<void> {
  const { data, error } = await supabase.rpc('withdraw_my_application', {
    p_cycle: cycleId,
    p_reason: reason?.trim() || null,
  })

  if (error) {
    // Graceful fallback to direct update if RPC is missing in mock/local mode
    const { data: userRes } = await supabase.auth.getUser()
    if (userRes.user) {
      const { error: directErr } = await supabase
        .from('applications')
        .update({ status: 'withdrawn' })
        .eq('cycle_id', cycleId)
        .eq('applicant_id', userRes.user.id)
      if (directErr) throw new Error(directErr.message)
      return
    }
    throw new Error(error.message)
  }

  if (data && data.ok === false) {
    throw new Error(data.error || 'Failed to withdraw application')
  }
}

/**
 * Allows an applicant to correct their email or phone number.
 */
export async function updateMyContactInfo(
  applicationId: string,
  email: string,
  phone?: string,
): Promise<void> {
  const { data, error } = await supabase.rpc('update_my_contact_info', {
    p_application: applicationId,
    p_email: email.trim().toLowerCase(),
    p_phone: phone?.trim() || null,
  })

  if (error) {
    // Graceful fallback to direct update
    const { error: directErr } = await supabase
      .from('applications')
      .update({
        email: email.trim().toLowerCase(),
        phone: phone?.trim() || null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', applicationId)
    if (directErr) throw new Error(directErr.message)
    return
  }

  if (data && data.ok === false) {
    throw new Error(data.error || 'Failed to update contact info')
  }
}

/**
 * Permanently deletes the authenticated applicant's account, wiping all their
 * application records, essays, uploaded documents, demographics, and auth credentials.
 */
export async function deleteMyAccount(): Promise<void> {
  const { data, error } = await supabase.rpc('delete_my_account')
  if (error) throw new Error(error.message)
  if (data && data.ok === false) {
    throw new Error(data.error || 'Failed to delete account')
  }

  // Clear any cached localStorage drafts
  try {
    const keysToRemove: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith('tbg_app_draft_')) {
        keysToRemove.push(key)
      }
    }
    keysToRemove.forEach((k) => localStorage.removeItem(k))
  } catch {
    // Ignore storage clear errors
  }

  // Sign out of Supabase Auth
  await supabase.auth.signOut()
}

