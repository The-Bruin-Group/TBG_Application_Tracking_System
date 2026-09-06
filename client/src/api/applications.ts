import { supabase } from '../lib/supabase'
import { apiDelete, apiPatch, apiPost } from '../lib/api'
import { getSignedDocumentUrls } from '../lib/documents'
import type {
  Application,
  ApplicationStatus,
  DocumentSyncStatus,
  EssayResponse,
  FirstGen,
  Gender,
  GpaType,
  HearAbout,
  RaceEthnicity,
  Review,
  School,
  Standing,
  TimelineEvent,
  User,
} from '../types'
import { STAGE_ORDER } from '../types'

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
  'id, applicant_id, full_name, first_name, middle_name, last_name, email, phone, grad_year, standing, cohort, pool, majors, minor, gpa, gpa_type, hear_about, stage, status, submitted_at'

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
    cohort: row.cohort,
    pool: row.pool,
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
      supabase
        .from('documents')
        .select('application_id, storage_path, sync_status')
        .eq('kind', 'headshot')
        .in('application_id', ids),
    ])
    if (assignmentsRes.error) throw new Error(assignmentsRes.error.message)
    for (const a of assignmentsRes.data ?? []) {
      const list = assignedByApp.get(a.application_id) ?? []
      list.push(a.reviewer_id)
      assignedByApp.set(a.application_id, list)
    }

    // Headshots are bucket objects, so the Avatar needs a signed URL rather than
    // the raw path. One batched call for the whole page; a row still importing
    // has no object to sign yet and simply falls through to initials.
    const readyHeadshots = (headshotsRes.data ?? []).filter(
      (d) => d.storage_path && d.sync_status === 'ready',
    )
    const headshotUrls = await getSignedDocumentUrls(
      readyHeadshots.map((d) => d.storage_path),
    )
    for (const d of readyHeadshots) {
      const signed = headshotUrls.get(d.storage_path)
      if (signed) headshotByApp.set(d.application_id, signed)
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
  resume_url: string | null
  name_blocked_resume_url: string | null
  /** Import state, so the viewer can say "still importing" rather than "missing". */
  resume_sync_status: DocumentSyncStatus | null
  name_blocked_resume_sync_status: DocumentSyncStatus | null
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
    .select('kind, storage_path, sync_status')
    .eq('application_id', applicationId)
  if (dErr) throw new Error(dErr.message)

  const docPaths = (docs ?? []).map((d) => d.storage_path).filter(Boolean)
  const signedUrlMap = await getSignedDocumentUrls(docPaths)

  const byKind = new Map(
    (docs ?? []).map((d) => [d.kind, signedUrlMap.get(d.storage_path) ?? d.storage_path]),
  )
  const statusByKind = new Map((docs ?? []).map((d) => [d.kind, d.sync_status]))
  return {
    responses,
    resume_url: byKind.get('resume') ?? null,
    name_blocked_resume_url: byKind.get('name_blocked_resume') ?? null,
    resume_sync_status: statusByKind.get('resume') ?? null,
    name_blocked_resume_sync_status: statusByKind.get('name_blocked_resume') ?? null,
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


/**
 * Move an applicant to the next round (admin-only). Migrated behind the service
 * (Slice 3): the server owns the cohort transition, the status reset to
 * in_progress, and the audit event — all in one atomic transaction, gated on the
 * admin role. No-op on the last stage. Signature unchanged, so the call site
 * (Applicants.tsx) is untouched.
 */
export async function advanceStage(applicationId: string): Promise<void> {
  await apiPost(`/api/applications/${applicationId}/advance`)
}

/**
 * Record a final decision (admin-only). Accept/reject also lands the applicant on
 * the decision stage. Migrated behind the service (Slice 3).
 */
export async function setStatus(
  applicationId: string,
  status: ApplicationStatus,
): Promise<void> {
  await apiPost(`/api/applications/${applicationId}/status`, { status })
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
  type: 'text' | 'multiple_choice' | 'checkbox' | 'dropdown'
  options: string[]
}

export async function getQuestions(cycleId: string): Promise<Question[]> {
  const { data, error } = await supabase
    .from('questions')
    .select('id, cycle_id, key, position, prompt, help_text, is_scored, is_required, word_limit, type, options')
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
    .select('kind, storage_path, filename, sync_status')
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
    resume_sync_status: resumeDoc?.sync_status ?? undefined,
    name_blocked_resume_url: nameBlockedDoc?.storage_path ?? '',
    name_blocked_resume_filename: nameBlockedDoc?.filename ?? '',
    name_blocked_resume_sync_status: nameBlockedDoc?.sync_status ?? undefined,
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

/**
 * Submit a new application.
 *
 * Migrated off the direct-to-Postgres path (Slice 1 of the backend migration).
 * This posts to the Cloudflare Worker Hono backend, which performs the applications, responses,
 * documents, demographics, and audit-event writes as ONE atomic transaction.
 * Previously these were four-to-five separate supabase-js calls from the browser,
 * so a tab close or network drop mid-sequence could leave a half-created
 * application. The server returns the created application in the same shape
 * getMyApplication produces.
 */
export async function createApplication(
  payload: ApplicationSubmissionPayload,
): Promise<Application> {
  return apiPost<Application>('/api/applications', payload)
}

/**
 * Edit an existing application.
 *
 * Migrated off the direct-to-Postgres path (Slice 2). This PATCHes the Cloudflare Worker
 * backend, which applies the applications update and the responses/documents/
 * demographics upserts as ONE atomic transaction under RLS impersonation, and
 * returns the application in the same shape getMyApplication produces.
 *
 * The server owns the standing->pool derivation and locks `standing` after
 * submission (the form disables that field when editing), so nothing here derives
 * pool. The exported signature is unchanged, so callers stay untouched.
 */
export async function updateApplication(
  applicationId: string,
  payload: Partial<ApplicationSubmissionPayload>,
): Promise<Application> {
  return apiPatch<Application>(`/api/applications/${applicationId}`, payload)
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

  const currentIndex = STAGE_ORDER.indexOf(app.stage)

  return STAGE_ORDER.map((stage, i): TimelineEvent => {
    const state = i < currentIndex ? 'complete' : i === currentIndex ? 'current' : 'upcoming'

    let occurred_at: string | null = null
    let detail: string | null = null

    if (stage === 'application') {
      occurred_at = app.submitted_at
      detail = 'Application received'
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
 * application records, essays, uploaded documents, demographics, and auth
 * credentials. Routed through the Worker (not a direct RPC): the DB rows are
 * deleted server-side, then the applicant's document blobs are purged with the
 * service role — SQL can't delete storage objects and a submitted applicant
 * can't remove their own resume via the Storage API.
 */
export async function deleteMyAccount(): Promise<void> {
  await apiDelete('/api/account')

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

