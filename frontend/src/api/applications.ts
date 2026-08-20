import { supabase } from '../lib/supabase'
import type {
  Application,
  ApplicationStatus,
  EssayResponse,
  InterviewSlot,
  Review,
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
  'id, applicant_id, full_name, first_name, middle_name, last_name, email, phone, grad_year, standing, pool, majors, minor, gpa, gpa_type, hear_about, stage, status, submitted_at'

function toApplication(row: any, assignedReviewerIds: string[]): Application {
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
  if (ids.length) {
    const { data: assignments, error: aErr } = await supabase
      .from('review_assignments')
      .select('application_id, reviewer_id')
      .in('application_id', ids)
    if (aErr) throw new Error(aErr.message)
    for (const a of assignments ?? []) {
      const list = assignedByApp.get(a.application_id) ?? []
      list.push(a.reviewer_id)
      assignedByApp.set(a.application_id, list)
    }
  }

  return rows.map((r) => toApplication(r, assignedByApp.get(r.id) ?? []))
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

  // Documents are recorded but nothing uploads yet, so `storage_path` is not a
  // fetchable URL. Signed URLs come with the file-storage work; until then the
  // drawer shows "not uploaded" rather than a dead link.
  const { data: docs, error: dErr } = await supabase
    .from('documents')
    .select('kind, storage_path')
    .eq('application_id', applicationId)
  if (dErr) throw new Error(dErr.message)

  const byKind = new Map((docs ?? []).map((d) => [d.kind, d.storage_path]))
  return {
    responses,
    resume_url: byKind.get('resume') ?? null,
    name_blocked_resume_url: byKind.get('name_blocked_resume') ?? null,
  }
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
 */
export async function advanceStage(applicationId: string): Promise<void> {
  const { data: current, error: readErr } = await supabase
    .from('applications')
    .select('stage, status')
    .eq('id', applicationId)
    .single()
  if (readErr) throw new Error(readErr.message)

  const next = STAGE_ORDER[STAGE_ORDER.indexOf(current.stage) + 1]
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
