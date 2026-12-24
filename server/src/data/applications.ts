import type {
  ApplicationSubmissionPayload,
  ApplicationUpdatePayload,
  Bindings,
  DocumentKind,
  Stage,
} from '../types'
import type { Actor } from '../authz/actor'
import type { RoundPhase } from '../authz/phase'
import { HttpError, conflict, forbidden, notFound } from '../authz/errors'
import {
  applicantCanEdit,
  canEditApplication,
  isAdmin,
  isStaff,
  ownsApplication,
  requireAdmin,
  storagePathBelongsTo,
  type StoragePathOwner,
} from '../authz/policies'
import { numericOrNull, pick } from './shape'
import { applicantFacingStatus, autoRejectByCohort } from './autoReject'
import { serviceClient } from './client'
import { findUclaUid } from './users'

/**
 * An application plus the cycle facts every policy needs about it.
 *
 * Most authorization questions are "this actor, this application, in this
 * application's cycle": who owns it, which round names are blind in, which
 * phase edits are open in, whether the deadline has passed. Loading both in one
 * embedded select means each data function asks the database once and then
 * runs as many policy checks as it likes against the result.
 */
export interface ApplicationContext {
  id: string
  applicant_id: string | null
  cycle_id: string
  cycle: {
    current_stage: Stage
    current_phase: RoundPhase
    applications_close_at: string | null
  }
}

export async function findApplicationContext(
  env: Bindings,
  applicationId: string,
): Promise<ApplicationContext> {
  const { data, error } = await serviceClient(env)
    .from('applications')
    .select('id, applicant_id, cycle_id, cycle:cycles(current_stage, current_phase, applications_close_at)')
    .eq('id', applicationId)
    .maybeSingle()

  if (error) throw new Error(`application lookup failed: ${error.message}`)
  if (!data) throw notFound('application not found')
  return data as unknown as ApplicationContext
}

// ---------------------------------------------------------------------------
// The applicant form: submit and edit
// ---------------------------------------------------------------------------

const CLOSED = 'applications are closed for this cycle.'
const NOT_OPEN = 'applications are not open yet for this cycle.'

/**
 * The form fields an applicant (or an admin on their behalf) may write. stage,
 * status, pool, cycle_id and applicant_id are absent on purpose: the
 * protect_application_* triggers are gone (stage 3d) and the Worker is the only
 * writer, so this list is what keeps an applicant from moving themselves
 * forward. standing is absent
 * because it is locked after submission (it decides the pool).
 */
const PROFILE_COLUMNS = [
  'first_name',
  'middle_name',
  'last_name',
  'email',
  'phone',
  'grad_year',
  'majors',
  'minor',
  'gpa',
  'gpa_type',
  'hear_about',
] as const

type DocumentFields = Pick<
  ApplicationUpdatePayload,
  | 'resume_filename' | 'resume_url' | 'resume_byte_size'
  | 'name_blocked_resume_filename' | 'name_blocked_resume_url' | 'name_blocked_resume_byte_size'
  | 'headshot_filename' | 'headshot_url' | 'headshot_byte_size'
>

const CONTENT_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
}

/**
 * The documents rows a form save records, with every path checked.
 *
 * A blank path, or the http/blob URL an older client sent, means "where it
 * belongs" and becomes `{application id}/{kind}.{ext}` — what the route always
 * did. Anything else must name an object in this application's own folders
 * (storagePathBelongsTo); a path into someone else's folder is refused rather
 * than quietly replaced, because a legitimate client never sends one.
 */
function documentRows(payload: DocumentFields, owner: StoragePathOwner) {
  const kinds: { kind: DocumentKind; filename?: string | null; path?: string | null; size?: number | null; ext: string }[] = [
    { kind: 'resume', filename: payload.resume_filename, path: payload.resume_url, size: payload.resume_byte_size, ext: 'pdf' },
    { kind: 'name_blocked_resume', filename: payload.name_blocked_resume_filename, path: payload.name_blocked_resume_url, size: payload.name_blocked_resume_byte_size, ext: 'pdf' },
    { kind: 'headshot', filename: payload.headshot_filename, path: payload.headshot_url, size: payload.headshot_byte_size, ext: 'jpg' },
  ]

  return kinds
    .filter((d) => d.filename)
    .map(({ kind, filename, path, size, ext }) => {
      const requested = (path || '').trim()
      const useDefault = !requested || requested.startsWith('http') || requested.startsWith('blob:')
      const storagePath = useDefault ? `${owner.id}/${kind}.${ext}` : requested
      if (!useDefault && !storagePathBelongsTo(storagePath, kind, owner)) {
        throw new HttpError(422, 'That upload does not belong to this application; upload the file again.')
      }
      const actualExt = storagePath.slice(storagePath.lastIndexOf('.') + 1).toLowerCase()
      return {
        application_id: owner.id,
        kind,
        storage_path: storagePath,
        filename: filename!,
        content_type: CONTENT_TYPES[actualExt] ?? CONTENT_TYPES[ext],
        byte_size: size ?? 1,
      }
    })
}

function responseRows(appId: string, responses: { prompt_id?: string | null; answer?: string | null }[]) {
  return responses
    .filter((r) => r.prompt_id)
    .map((r) => ({
      application_id: appId,
      question_id: r.prompt_id!,
      // `answer` is jsonb (migration 043); the compute_word_count trigger
      // derives word_count from it, so it is never sent.
      answer: r.answer || '',
    }))
}

/**
 * A write the database refused because of the data, which the applicant can
 * fix, reaches them as a 422 in plain words; anything else is a bug and becomes
 * a generic 500 rather than a Postgres message on the form.
 */
function formRefusal(what: string, error: { code?: string; message: string }): Error {
  if (error.code === '23503') {
    return new HttpError(422, 'Some answers are for questions that are no longer on the form; reload and try again.')
  }
  if (error.code === '23514' || error.code === '23502' || error.code?.startsWith('22')) {
    return new HttpError(422, 'The application has a value that is not allowed.')
  }
  return new Error(`${what} failed: ${error.message}`)
}

/**
 * An application is unique per cycle by account, by UCLA UID and by email. Only
 * the first is certainly the caller's own; the others can be a row an admin
 * imported that no account is linked to, which the applicant cannot see, so
 * "you already have one" would send them looking for something not there.
 */
function duplicateRefusal(message: string): HttpError {
  if (/ucla_uid|email/i.test(message)) {
    return conflict('An application with your UCLA UID or email already exists in this cycle. Please contact us.')
  }
  return conflict('You already have an application in this cycle.')
}

/**
 * Submit a new application for the signed-in applicant.
 *
 * Replaces applications_insert_self (applicant_id = auth.uid()) and the
 * deadline in documents_write_own/responses_write_own, which used to refuse the
 * follow-up writes after the close and roll the insert back. Now the window
 * (live cycle, open date, deadline) is checked first and nothing is written.
 *
 * The UCLA UID comes from the account, never the request: it is what keeps one
 * person to one application per cycle, across this form and the spreadsheet
 * import, so an applicant must not be able to type someone else's.
 *
 * The id is generated here so every document path can be checked before the
 * first write. The five writes are not one transaction; if a later one fails the
 * application is deleted again, as before.
 */
export async function submitApplication(env: Bindings, actor: Actor, payload: ApplicationSubmissionPayload) {
  if (payload.applicant_id !== actor.id) {
    throw forbidden('You can only submit an application for your own account')
  }

  const db = serviceClient(env)
  const { data: cycle, error: cycleErr } = await db
    .from('cycles')
    .select('current_stage, is_active, applications_open_at, applications_close_at')
    .eq('id', payload.cycle_id)
    .maybeSingle()
  if (cycleErr) throw new Error(`cycle lookup failed: ${cycleErr.message}`)
  if (!cycle) throw notFound('cycle not found')
  if (!cycle.is_active || !applicantCanEdit(actor, { applicant_id: actor.id }, cycle)) throw forbidden(CLOSED)
  if (cycle.applications_open_at && new Date() < new Date(cycle.applications_open_at)) throw forbidden(NOT_OPEN)

  const uclaUid = await findUclaUid(env, actor.id)
  if (!uclaUid) {
    throw new HttpError(422, 'Your account has no UCLA UID, which an application needs. Please contact us to add it.')
  }

  const appId = crypto.randomUUID()
  const docs = documentRows(payload, { id: appId, applicant_id: actor.id })

  const { error: appError } = await db.from('applications').insert({
    id: appId,
    cycle_id: payload.cycle_id,
    applicant_id: actor.id,
    ucla_uid: uclaUid,
    ...pick(payload, PROFILE_COLUMNS),
    standing: payload.standing,
    stage: 'application',
    status: 'in_progress',
    submitted_at: new Date().toISOString(),
  })
  if (appError) {
    if (appError.code === '23505') throw duplicateRefusal(appError.message)
    throw formRefusal('application insert', appError)
  }

  try {
    const responses = responseRows(appId, payload.responses ?? [])
    if (responses.length > 0) {
      const { error } = await db.from('application_responses').insert(responses)
      if (error) throw formRefusal('responses insert', error)
    }

    if (docs.length > 0) {
      const { error } = await db.from('documents').insert(docs)
      if (error) throw formRefusal('documents insert', error)
    }

    const { error: eventError } = await db.from('application_events').insert({
      application_id: appId,
      actor_id: actor.id,
      to_stage: 'application',
      to_status: 'in_progress',
      note: 'Application submitted by candidate',
    })
    if (eventError) throw new Error(`event insert failed: ${eventError.message}`)
  } catch (err) {
    const { error: cleanupErr } = await db.from('applications').delete().eq('id', appId)
    if (cleanupErr) console.error('submit: failed to remove the partial application', appId, cleanupErr.message)
    throw err
  }

  // #171: a junior or senior is rejected as the application lands. Held back
  // from the applicant's own view until the Decision round, like any decision.
  await autoRejectByCohort(env, [appId])
  return loadApplicationView(env, appId, actor)
}

/**
 * Edit an application's form fields, answers and uploads.
 *
 * Who: the applicant until the deadline, or an admin at any time (the old
 * applications_update / *_write_own policies). A member can see the
 * application but not change it, so they get 403; anyone else gets 404.
 */
export async function updateApplication(
  env: Bindings,
  actor: Actor,
  appId: string,
  payload: ApplicationUpdatePayload,
) {
  const db = serviceClient(env)
  const { data, error: fetchError } = await db
    .from('applications')
    .select('id, applicant_id, standing, cycle:cycles(current_stage, applications_close_at)')
    .eq('id', appId)
    .maybeSingle()
  if (fetchError) throw new Error(`application lookup failed: ${fetchError.message}`)

  const app = data as unknown as (StoragePathOwner & {
    standing: string
    cycle: { current_stage: Stage; applications_close_at: string | null }
  }) | null
  if (!app || !(ownsApplication(actor, app) || isStaff(actor))) throw notFound('Application not found')
  if (!canEditApplication(actor, app, app.cycle)) {
    throw forbidden(ownsApplication(actor, app) ? CLOSED : 'admin only')
  }

  if (payload.standing != null && payload.standing !== app.standing) {
    throw new HttpError(422, "standing can't be changed after submission; contact an admin.")
  }

  // Checked before anything is written, so a refused path changes nothing.
  const docs = documentRows(payload, app)

  const { error: updateError } = await db
    .from('applications')
    .update({ ...pick(payload, PROFILE_COLUMNS), updated_at: new Date().toISOString() })
    .eq('id', appId)
  if (updateError) throw formRefusal('application update', updateError)

  if (payload.responses !== undefined) {
    const responses = responseRows(appId, payload.responses).map((r) => ({
      ...r,
      updated_at: new Date().toISOString(),
    }))
    if (responses.length > 0) {
      const { error } = await db
        .from('application_responses')
        .upsert(responses, { onConflict: 'application_id,question_id' })
      if (error) throw formRefusal('responses upsert', error)
    }
  }

  if (docs.length > 0) {
    const { error } = await db.from('documents').upsert(docs, { onConflict: 'application_id,kind' })
    if (error) throw formRefusal('documents upsert', error)
  }

  return loadApplicationView(env, appId, actor)
}

/**
 * The application as the form reads it back — the shape getMyApplication
 * produces. Only called after the caller was authorized to write it.
 */
async function loadApplicationView(env: Bindings, appId: string, viewer: Actor) {
  const db = serviceClient(env)
  const [
    { data: app, error: appError },
    { data: responses, error: responsesError },
    { data: docs, error: docsError },
  ] = await Promise.all([
    db
      .from('applications')
      .select(`
        id, applicant_id, full_name, first_name, middle_name, last_name,
        email, phone, grad_year, standing, cohort, pool, majors, minor, gpa, gpa_type,
        hear_about, stage, status, submitted_at, cycle:cycles(current_stage)
      `)
      .eq('id', appId)
      .maybeSingle(),
    db
      .from('application_responses')
      .select('answer, question_id, questions(id, prompt, position)')
      .eq('application_id', appId),
    db
      .from('documents')
      .select('kind, storage_path, filename, sync_status')
      .eq('application_id', appId),
  ])

  if (appError) throw new Error(`application read failed: ${appError.message}`)
  if (!app) throw notFound('Application not found')
  if (responsesError) throw new Error(`responses read failed: ${responsesError.message}`)
  if (docsError) throw new Error(`documents read failed: ${docsError.message}`)

  const formattedResponses = (responses || [])
    .map((r: any) => ({
      prompt_id: r.question_id || r.questions?.id,
      prompt: r.questions?.prompt || '',
      answer: r.answer || '',
      position: r.questions?.position ?? 0,
    }))
    .sort((a, b) => a.position - b.position)
    .map(({ position: _position, ...rest }) => rest)

  const byKind: Record<string, { storage_path: string; filename: string; sync_status: string }> = {}
  for (const d of docs || []) byKind[d.kind] = d

  return {
    id: app.id,
    applicant_id: app.applicant_id,
    full_name: app.full_name,
    first_name: app.first_name,
    middle_name: app.middle_name,
    last_name: app.last_name,
    email: app.email,
    phone: app.phone,
    grad_year: app.grad_year,
    standing: app.standing,
    major: app.majors,
    majors: app.majors,
    minor: app.minor,
    gpa: numericOrNull(app.gpa),
    gpa_type: app.gpa_type,
    hear_about: app.hear_about || [],
    submitted_at: app.submitted_at,
    stage: app.stage,
    // Staff see the real status; the applicant sees a decision only once the
    // cycle reaches the Decision round (#171).
    status: isStaff(viewer)
      ? app.status
      : applicantFacingStatus(app.status, (app as unknown as { cycle: { current_stage: string } | null }).cycle?.current_stage),
    resume_url: byKind['resume']?.storage_path || '',
    resume_filename: byKind['resume']?.filename || '',
    resume_sync_status: byKind['resume']?.sync_status,
    name_blocked_resume_url: byKind['name_blocked_resume']?.storage_path || '',
    name_blocked_resume_filename: byKind['name_blocked_resume']?.filename || '',
    name_blocked_resume_sync_status: byKind['name_blocked_resume']?.sync_status,
    headshot_filename: byKind['headshot']?.filename || '',
    headshot_url: byKind['headshot']?.storage_path || undefined,
    responses: formattedResponses,
    assigned_reviewer_ids: [],
  }
}

// ---------------------------------------------------------------------------
// The applicant's own application: read, withdraw, correct contact details
// ---------------------------------------------------------------------------

/**
 * The caller's own application in `cycleId` (or their latest), or null. Scoped
 * by applicant_id = the verified caller, so it can only ever find their own —
 * the applications_self policy's first branch.
 */
export async function findMyApplication(env: Bindings, actor: Actor, cycleId?: string) {
  let query = serviceClient(env).from('applications').select('id').eq('applicant_id', actor.id)
  if (cycleId) query = query.eq('cycle_id', cycleId)
  const { data, error } = await query.order('created_at', { ascending: false }).limit(1)
  if (error) throw new Error(`application lookup failed: ${error.message}`)
  const id = data?.[0]?.id as string | undefined
  if (!id) return null

  return loadApplicationView(env, id, actor)
}

/**
 * Withdraw the caller's own application in `cycleId` — the TypeScript
 * successor to withdraw_my_application, which read auth.uid() and so found
 * nothing under the service key. Idempotent. The event records the applicant.
 */
export async function withdrawMyApplication(env: Bindings, actor: Actor, cycleId: string, reason?: string | null) {
  const db = serviceClient(env)
  const { data: app, error } = await db
    .from('applications')
    .select('id, stage, status')
    .eq('cycle_id', cycleId)
    .eq('applicant_id', actor.id)
    .maybeSingle()
  if (error) throw new Error(`application lookup failed: ${error.message}`)
  if (!app) throw notFound('application not found for this cycle')
  if (app.status === 'withdrawn') return { application_id: app.id as string, already_withdrawn: true }

  // One RPC sets the status and records the event, so they commit or fail
  // together. 'withdrawn' is not a decision, so the round is left as it is.
  const { data: changed, error: withdrawError } = await db.rpc('batch_set_candidate_status_for_actor', {
    p_app_ids: [app.id],
    p_status: 'withdrawn',
    p_note: reason?.trim() || 'Application withdrawn by candidate',
    p_actor: actor.id,
  })
  if (withdrawError) throw new Error(`withdraw failed: ${withdrawError.message}`)
  // Deleted between the lookup and the change.
  if (changed === 0) throw notFound('application not found for this cycle')

  return { application_id: app.id as string, already_withdrawn: false }
}

/**
 * Correct the email and phone on an application — the successor to
 * update_my_contact_info. The applicant or an admin; not after the deadline
 * check, on purpose: this is how an applicant fixes a typo'd address after
 * applications close. A withdrawn application is left alone.
 */
export async function updateContactInfo(
  env: Bindings,
  actor: Actor,
  appId: string,
  input: { email: string; phone?: string | null },
) {
  const db = serviceClient(env)
  const { data: app, error } = await db
    .from('applications')
    .select('id, applicant_id, status')
    .eq('id', appId)
    .maybeSingle()
  if (error) throw new Error(`application lookup failed: ${error.message}`)
  if (!app || !(ownsApplication(actor, app) || isStaff(actor))) throw notFound('application not found')
  if (!ownsApplication(actor, app) && !isAdmin(actor)) throw forbidden('admin only')
  if (app.status === 'withdrawn') throw conflict('a withdrawn application cannot be changed')

  const { error: updateError } = await db
    .from('applications')
    .update({ email: input.email, phone: input.phone || null, updated_at: new Date().toISOString() })
    .eq('id', appId)
  if (updateError) throw formRefusal('contact update', updateError)
}

// ---------------------------------------------------------------------------
// Admin: move one applicant to the next round
// ---------------------------------------------------------------------------

const COHORT: Stage[] = ['application', 'coffee_chat', 'group_showcase', 'decision']

/**
 * Advance one application to the next cohort round and reset it to in_progress
 * (admin only). A candidate already in the last round is left where they are.
 * The move and its application_events row are written by one RPC, so they
 * commit or fail together; the event names the admin, which under the service
 * key only this code knows.
 */
export async function advanceApplication(env: Bindings, actor: Actor, appId: string) {
  requireAdmin(actor)
  const db = serviceClient(env)

  const { data: current, error: fetchError } = await db
    .from('applications')
    .select('stage, status')
    .eq('id', appId)
    .maybeSingle()
  if (fetchError) throw new Error(`application lookup failed: ${fetchError.message}`)
  if (!current) throw notFound('Application not found')

  const index = COHORT.indexOf(current.stage)
  if (index === -1 || index >= COHORT.length - 1) {
    return { stage: current.stage as Stage, status: current.status as string }
  }
  const nextStage = COHORT[index + 1]

  const { data: moved, error: advanceError } = await db.rpc('batch_advance_candidates_for_actor', {
    p_app_ids: [appId],
    p_target_stage: nextStage,
    p_actor: actor.id,
  })
  if (advanceError) throw new Error(`advance failed: ${advanceError.message}`)
  // Deleted between the lookup and the move.
  if (moved === 0) throw notFound('Application not found')

  return { stage: nextStage, status: 'in_progress' }
}
