import { supabase } from '../lib/supabase'
import { apiDelete, apiGet, apiPatch, apiPost } from '../lib/api'
import { getSignedDocumentUrls } from '../lib/documents'
import type {
  Application,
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
    // Filled lazily when the drawer opens — the table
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

  // Keyed by application, but deliberately a Set: review_assignments is keyed by
  // (application_id, reviewer_id, stage), so one reviewer carried across the
  // group showcase and the final round is two rows and the same person twice.
  // The roster renders these as React children keyed by reviewer id, which a
  // duplicate breaks outright.
  const assignedByApp = new Map<string, Set<string>>()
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
      const set = assignedByApp.get(a.application_id) ?? new Set<string>()
      set.add(a.reviewer_id)
      assignedByApp.set(a.application_id, set)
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
    toApplication(r, [...(assignedByApp.get(r.id) ?? [])], headshotByApp.get(r.id)),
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
  return apiGet<Question[]>(`/api/cycles/${cycleId}/questions`)
}

/**
 * The signed-in applicant's own application in `cycleId` (or their latest), or
 * null. The Worker scopes it to the caller; there is no way to ask for anyone
 * else's.
 */
export async function getMyApplication(cycleId?: string): Promise<Application | null> {
  const query = cycleId ? `?cycle_id=${encodeURIComponent(cycleId)}` : ''
  return apiGet<Application | null>(`/api/applications/mine${query}`)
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
  resume_byte_size?: number
  name_blocked_resume_filename?: string
  name_blocked_resume_url?: string
  name_blocked_resume_byte_size?: number
  headshot_filename?: string
  headshot_url?: string
  headshot_byte_size?: number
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

export interface ApplicationImportRow {
  ucla_uid: string
  first_name: string
  middle_name?: string | null
  last_name: string
  email: string
  phone?: string | null
  grad_year: number
  standing?: Standing | null
  majors: string
  minor?: string | null
  gpa?: number
  gpa_type?: GpaType | null
  responses?: Record<string, string>
  resume_url: string
  name_blocked_resume_url: string
  headshot_url?: string | null
}

export interface ApplicationImportRequest {
  cycle_id: string
  overwrite: boolean
  rows: ApplicationImportRow[]
}

export interface ApplicationImportResult {
  ok: boolean
  total: number
  created: number
  updated: number
  skipped: number
  enqueued_documents: number
  errors: { row: number; ucla_uid?: string; email?: string; message: string }[]
}

/**
 * Bulk import applicant rows from parsed CSV data.
 * Enqueues documents for background Google Drive sync.
 */
export async function importApplications(
  payload: ApplicationImportRequest,
): Promise<ApplicationImportResult> {
  return apiPost<ApplicationImportResult>('/api/applications/import', payload)
}

/**
 * The applicant's progress through the rounds, built from what the page
 * already has — the application and its cycle — rather than fetched.
 */
export function buildTimeline(
  app: Pick<Application, 'stage' | 'submitted_at'>,
  decisionsReleaseAt?: string | null,
): TimelineEvent[] {
  const currentIndex = STAGE_ORDER.indexOf(app.stage)

  return STAGE_ORDER.map((stage, i): TimelineEvent => {
    const state = i < currentIndex ? 'complete' : i === currentIndex ? 'current' : 'upcoming'

    let occurred_at: string | null = null
    let detail: string | null = null

    if (stage === 'application') {
      occurred_at = app.submitted_at
      detail = 'Application received'
    } else if (stage === 'decision' && state === 'current') {
      detail = decisionsReleaseAt
        ? `Decisions release ${new Date(decisionsReleaseAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}`
        : 'Decisions release soon'
    }

    return { stage, state, occurred_at, detail }
  })
}

/** The applicant withdraws their own application in `cycleId`. Idempotent. */
export async function withdrawMyApplication(cycleId: string, reason?: string): Promise<void> {
  await apiPost('/api/applications/withdraw', { cycle_id: cycleId, reason: reason?.trim() || null })
}

/** The applicant (or an admin) corrects the email and phone on an application. */
export async function updateMyContactInfo(
  applicationId: string,
  email: string,
  phone?: string,
): Promise<void> {
  await apiPatch(`/api/applications/${applicationId}/contact`, {
    email: email.trim().toLowerCase(),
    phone: phone?.trim() || null,
  })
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

