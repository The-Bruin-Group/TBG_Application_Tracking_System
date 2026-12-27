import { supabase } from '../lib/supabase'
import { apiDelete, apiGet, apiPatch, apiPost } from '../lib/api'
import type {
  Application,
  GpaType,
  HearAbout,
  Review,
  Standing,
  TimelineEvent,
  User,
} from '../types'
import { COHORT_STAGES } from '../types'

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

/**
 * Reviews written about one application: every review for an admin, only your
 * own for a member.
 */
export async function listReviews(applicationId: string): Promise<Review[]> {
  return apiGet<Review[]>(`/api/applications/${applicationId}/reviews`)
}

export type QuestionType = 'text' | 'short_text' | 'multiple_choice' | 'checkbox' | 'dropdown' | 'link' | 'date'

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
  type: QuestionType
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

/**
 * The applicant's progress through the rounds, built from what the page
 * already has — the application and its cycle — rather than fetched. Group
 * Showcase and Final Round are one step: nobody is cut between them.
 */
export function buildTimeline(
  app: Pick<Application, 'stage' | 'status' | 'submitted_at'>,
  decisionsReleaseAt?: string | null,
): TimelineEvent[] {
  const currentIndex = COHORT_STAGES.indexOf(app.stage === 'final_round' ? 'group_showcase' : app.stage)

  return COHORT_STAGES.map((stage, i): TimelineEvent => {
    const state = i < currentIndex ? 'complete' : i === currentIndex ? 'current' : 'upcoming'

    let occurred_at: string | null = null
    let detail: string | null = null

    if (stage === 'application') {
      occurred_at = app.submitted_at
      detail = 'Application received'
    } else if (stage === 'decision' && state === 'current' && app.status === 'in_progress') {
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

