import { supabase } from '../lib/supabase'
import { getSignedDocumentUrls } from '../lib/documents'
import type {
  Application,
  EssayResponse,
  GpaType,
  HearAbout,
  Review,
  Role,
  Stage,
  Standing,
} from '../types'

/**
 * Live review and grading queue API.
 */

/**
 * Loads the grading queue for a given stage and reviewer.
 * - Members receive their assigned applications from review_assignments (or name-blind view for Round 1).
 * - Admins receive all active applicants in the round.
 */
export async function listGradingQueue(
  cycleId: string,
  stage: Stage,
  reviewerId: string,
  role: Role,
  groupId?: string | null,
): Promise<Application[]> {
  let appIds: string[] = []

  if (stage === 'final_round') {
    // In Final Round: all active candidates at the final cohort gate (group_showcase / final_round)
    // are available to grade for any reviewer (members and admins).
    const { data, error } = await supabase
      .from('applications')
      .select('id')
      .eq('cycle_id', cycleId)
      .in('stage', ['group_showcase', 'final_round'])
      .neq('status', 'withdrawn')
      .neq('status', 'rejected')
    if (error) throw new Error(error.message)
    appIds = (data ?? []).map((r) => r.id)
  } else if (groupId && (stage === 'coffee_chat' || stage === 'group_showcase')) {
    // If a specific group is selected, scope the queue to that group's candidates for both admins and members
    const { data, error } = await supabase
      .from('pnm_group_members')
      .select('application_id, pnm_groups!inner(cycle_id)')
      .eq('group_id', groupId)
      .eq('stage', stage)
      .eq('pnm_groups.cycle_id', cycleId)
    if (error) throw new Error(error.message)
    appIds = (data ?? []).map((r) => r.application_id)
  } else if (role === 'admin') {
    const { data, error } = await supabase
      .from('applications')
      .select('id')
      .eq('cycle_id', cycleId)
      .eq('stage', stage)
      .neq('status', 'withdrawn')
    if (error) throw new Error(error.message)
    appIds = (data ?? []).map((r) => r.id)
  } else {
    // Member role
    if (stage === 'application') {
      // In resume round, members read unwithdrawn applications
      const { data, error } = await supabase
        .from('reviewer_applications')
        .select('id')
        .eq('cycle_id', cycleId)
        .eq('stage', stage)
        .neq('status', 'withdrawn')
      if (error) throw new Error(error.message)
      appIds = (data ?? []).map((r) => r.id)
    } else {
      // Live interview rounds: member reads their assigned candidates
      const { data, error } = await supabase
        .from('review_assignments')
        .select('application_id, applications!inner(cycle_id, stage, status)')
        .eq('reviewer_id', reviewerId)
        .eq('stage', stage)
        .eq('applications.cycle_id', cycleId)
        .neq('applications.status', 'withdrawn')
      if (error) throw new Error(error.message)
      appIds = (data ?? []).map((r: any) => r.application_id)
    }
  }

  if (appIds.length === 0) return []

  // Query application details through reviewer_applications view (to respect name blinding)
  const { data: rows, error: readErr } = await supabase
    .from('reviewer_applications')
    .select(
      'id, cycle_id, pool, grad_year, standing, majors, minor, gpa, gpa_type, hear_about, stage, status, submitted_at, display_code, first_name, last_name, full_name, email, phone, names_visible',
    )
    .in('id', appIds)
  if (readErr) throw new Error(readErr.message)

  // Query assigned reviewers for each application
  const { data: assignments } = await supabase
    .from('review_assignments')
    .select('application_id, reviewer_id')
    .in('application_id', appIds)
    .eq('stage', stage)

  const assignedByApp = new Map<string, string[]>()
  for (const a of assignments ?? []) {
    const list = assignedByApp.get(a.application_id) ?? []
    list.push(a.reviewer_id)
    assignedByApp.set(a.application_id, list)
  }

  // Query written responses
  const { data: respRows } = await supabase
    .from('application_responses')
    .select('application_id, answer, question:questions(id, prompt, position)')
    .in('application_id', appIds)

  const responsesByApp = new Map<string, EssayResponse[]>()
  for (const r of (respRows ?? []) as any[]) {
    const list = responsesByApp.get(r.application_id) ?? []
    list.push({
      prompt_id: r.question.id,
      prompt: r.question.prompt,
      answer: r.answer,
    })
    responsesByApp.set(r.application_id, list)
  }

  // Query documents (resumes)
  const { data: docRows } = await supabase
    .from('documents')
    .select('application_id, kind, storage_path')
    .in('application_id', appIds)

  const docPaths = (docRows ?? []).map((d) => d.storage_path).filter(Boolean)
  const signedUrlMap = await getSignedDocumentUrls(docPaths)

  const docsByApp = new Map<
    string,
    { resume?: string; nameBlocked?: string; headshot?: string }
  >()
  for (const doc of docRows ?? []) {
    const current = docsByApp.get(doc.application_id) ?? {}
    const resolved = signedUrlMap.get(doc.storage_path) ?? doc.storage_path
    if (doc.kind === 'resume') current.resume = resolved
    if (doc.kind === 'name_blocked_resume') current.nameBlocked = resolved
    // Raw headshot URL (Drive link passes through unsigned); the Avatar thumbnails it.
    if (doc.kind === 'headshot') current.headshot = doc.storage_path
    docsByApp.set(doc.application_id, current)
  }

  return (rows ?? []).map((r: any): Application => {
    const isBlind = !r.names_visible
    const docs = docsByApp.get(r.id) ?? {}

    return {
      id: r.id,
      applicant_id: r.id,
      full_name: isBlind ? r.display_code : r.full_name || r.display_code,
      first_name: isBlind ? undefined : r.first_name,
      last_name: isBlind ? undefined : r.last_name,
      email: isBlind ? '' : r.email,
      phone: isBlind ? undefined : r.phone,
      grad_year: r.grad_year,
      standing: r.standing as Standing,
      major: r.majors || 'Undeclared',
      majors: r.majors,
      minor: r.minor,
      gpa: Number(r.gpa),
      gpa_type: r.gpa_type as GpaType,
      hear_about: (r.hear_about ?? []) as HearAbout[],
      submitted_at: r.submitted_at,
      stage: r.stage as Stage,
      status: r.status,
      resume_url: isBlind ? (docs.nameBlocked ?? docs.resume ?? '') : (docs.resume ?? docs.nameBlocked ?? ''),
      name_blocked_resume_url: docs.nameBlocked,
      // Never expose a face in name-blind mode.
      headshot_url: isBlind ? undefined : docs.headshot,
      responses: responsesByApp.get(r.id) ?? [],
      assigned_reviewer_ids: assignedByApp.get(r.id) ?? [],
    }
  })
}

/**
 * Loads all reviews submitted or drafted by a specific reviewer.
 */
export async function listReviewsForReviewer(
  reviewerId: string,
  stage?: Stage,
): Promise<Review[]> {
  let query = supabase
    .from('reviews')
    .select('id, application_id, reviewer_id, stage, scores, note_fields, submitted_at')
    .eq('reviewer_id', reviewerId)

  if (stage) query = query.eq('stage', stage)

  const { data, error } = await query
  if (error) throw new Error(error.message)

  return (data ?? []).map((r) => ({
    id: r.id,
    application_id: r.application_id,
    reviewer_id: r.reviewer_id,
    stage: r.stage as Stage,
    scores: (r.scores ?? {}) as Record<string, number | null>,
    note_fields: (r.note_fields ?? {}) as Record<string, string>,
    submitted_at: r.submitted_at ?? null,
  }))
}

/**
 * Saves or updates a reviewer's scores and interview notes.
 */
export async function saveReview(input: {
  applicationId: string
  reviewerId: string
  stage: Stage
  scores: Record<string, number | null>
  noteFields: Record<string, string>
  submit: boolean
}): Promise<Review> {
  const submitted_at = input.submit ? new Date().toISOString() : null

  // Ensure null values are serialized properly in scores
  const cleanScores: Record<string, any> = {}
  for (const [k, v] of Object.entries(input.scores)) {
    cleanScores[k] = v === undefined ? null : v
  }

  const cleanNotes: Record<string, string> = {}
  for (const [k, v] of Object.entries(input.noteFields)) {
    cleanNotes[k] = String(v ?? '').trim()
  }

  const { data, error } = await supabase
    .from('reviews')
    .upsert(
      {
        application_id: input.applicationId,
        reviewer_id: input.reviewerId,
        stage: input.stage,
        scores: cleanScores,
        note_fields: cleanNotes,
        submitted_at,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'application_id,reviewer_id,stage' },
    )
    .select('id, application_id, reviewer_id, stage, scores, note_fields, submitted_at')
    .single()

  if (error) throw new Error(error.message)

  return {
    id: data.id,
    application_id: data.application_id,
    reviewer_id: data.reviewer_id,
    stage: data.stage as Stage,
    scores: (data.scores ?? {}) as Record<string, number | null>,
    note_fields: (data.note_fields ?? {}) as Record<string, string>,
    submitted_at: data.submitted_at ?? null,
  }
}
