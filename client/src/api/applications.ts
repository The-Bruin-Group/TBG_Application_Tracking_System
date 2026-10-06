import { apiGet, apiPost } from '../lib/api'
import type { Application, EssayResponse, GpaType, Review, Standing, User } from '../types'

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
