import { supabase } from '../lib/supabase'
import { apiDelete, apiGet, apiPatch, apiPost } from '../lib/api'
import type {
  Application,
  EssayResponse,
  GpaType,
  HearAbout,
  Review,
  Standing,
  TimelineEvent,
  User,
} from '../types'
import { STAGE_ORDER } from '../types'

/**
 * The admin-facing applicant reads and the three actions that move someone
 * through the funnel.
 *
 * These go through the Worker, which decides what each caller may see —
 * including whether a member gets names for the round (namesVisible in
 * server/src/authz/policies.ts). Nothing here reads the database directly.
 *
 * Every score shown on the screen still comes from Postgres (`application_scores`,
 * `review_scores` in ./scoring) — nothing here computes one.
 */

/**
 * Every application in the cycle, with its assigned reviewers and a signed
 * headshot (staff). Assignments come from `review_assignments`, which covers
 * the interview rounds — empty during the resume round, which is pairwise.
 */
export async function listApplications(cycleId: string): Promise<Application[]> {
  return apiGet<Application[]>(`/api/applications?cycle_id=${encodeURIComponent(cycleId)}`)
}

/**
 * Staff, for resolving reviewer ids to avatars. Reviewers are always staff, so
 * the applicant roster never needs to appear here.
 */
export async function listUsers(): Promise<User[]> {
  return apiGet<User[]>('/api/team/staff')
}

/** One application's written answers, in form order (staff, or the applicant). */
export async function getApplicationResponses(applicationId: string): Promise<EssayResponse[]> {
  return apiGet<EssayResponse[]>(`/api/applications/${applicationId}/responses`)
}

/**
 * Reviews written about one application: every review for an admin, only your
 * own for a member.
 */
export async function listReviews(applicationId: string): Promise<Review[]> {
  return apiGet<Review[]>(`/api/applications/${applicationId}/reviews`)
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
  /** Whether a name-blind reviewer may read the answer. Not is_scored. */
  blind_visible: boolean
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
  /** Null when the cycle's form does not ask for a GPA. */
  gpa: number | null
  gpa_type: GpaType
  hear_about: HearAbout[]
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
}

/**
 * Submit a new application.
 *
 * Migrated off the direct-to-Postgres path (Slice 1 of the backend migration).
 * This posts to the Cloudflare Worker Hono backend, which performs the applications, responses,
 * documents, and audit-event writes as ONE atomic transaction.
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
 * backend, which applies the applications update and the responses/documents
 * upserts as ONE atomic transaction under RLS impersonation, and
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
  /** The spreadsheet row this came from (header = 1); echoed back in the result. */
  source_row?: number
}

export interface ApplicationImportRequest {
  cycle_id: string
  overwrite: boolean
  rows: ApplicationImportRow[]
}

/** Why a row did not import as sent. Kept in step with server/src/types ImportIssueCode. */
export type ServerImportIssueCode =
  | 'missing_field'
  | 'bad_uid'
  | 'bad_email'
  | 'bad_grad_year'
  | 'bad_gpa'
  | 'bad_drive_link'
  | 'duplicate_in_file'
  | 'already_in_cycle'
  | 'invalid_value'

export interface ServerImportIssue {
  code: ServerImportIssueCode
  message: string
  field?: string
}

/** What the server did with one row it was sent, keyed by spreadsheet row. */
export interface ImportRowOutcome {
  row: number
  status: 'created' | 'updated' | 'skipped' | 'rejected'
  ucla_uid?: string | null
  email?: string
  issues: ServerImportIssue[]
}

export interface ApplicationImportResult {
  ok: boolean
  total: number
  created: number
  updated: number
  skipped: number
  rejected: number
  /** New junior/senior applications rejected at intake (#171); `rejected` is rows the file got wrong. */
  auto_rejected?: number
  enqueued_documents: number
  rows: ImportRowOutcome[]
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
 * application records, essays, uploaded documents, and auth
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

