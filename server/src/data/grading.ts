import type { Bindings, DocumentKind, Stage } from '../types'
import type { Actor } from '../authz/actor'
import { notFound } from '../authz/errors'
import {
  documentVisibleTo,
  isAdmin,
  namesVisible,
  requireStaff,
  storagePathBelongsTo,
  type CycleFacts,
} from '../authz/policies'
import { serviceClient } from './client'
import { signObjects } from './documents'
import { chunks } from './shape'

/**
 * The grading screen's reads: who is in the caller's queue for a round, what
 * they may see of each candidate, and the caller's own reviews.
 *
 * This is where the agreed visibility rules reach the grading surface:
 *   - names, email and phone follow namesVisible for the application's own
 *     cycle — hidden from members in the resume round, shown from coffee chat on;
 *   - each candidate carries ONE resume, chosen here: the named resume when
 *     names are visible (falling back to the blind one), otherwise only the
 *     blind one — never the named resume as a fallback, which the browser's
 *     reviewerDocument() used to allow;
 *   - headshots are shown to staff in every round.
 */

const ACTIVE = (status: string) => status !== 'withdrawn' && status !== 'rejected'
const GROUP_ROUNDS: Stage[] = ['coffee_chat', 'group_showcase']

export interface QueueQuery {
  cycle_id: string
  stage: Stage
  group_id?: string
}

/** Which applications are in the caller's queue — the five cases the screen had. */
async function queueApplicationIds(env: Bindings, actor: Actor, q: QueueQuery): Promise<string[]> {
  const db = serviceClient(env)

  // Final round: every active candidate at the final gate, for every grader.
  if (q.stage === 'final_round') {
    const { data, error } = await db
      .from('applications')
      .select('id, status')
      .eq('cycle_id', q.cycle_id)
      .in('stage', ['group_showcase', 'final_round'])
    if (error) throw new Error(`queue read failed: ${error.message}`)
    return (data ?? []).filter((r) => ACTIVE(r.status)).map((r) => r.id)
  }

  // A group round, from the draw rather than applications.stage: membership is
  // the record of who sat in the round and doesn't change when someone is
  // advanced mid-round. One group if chosen; every group for an admin.
  if (GROUP_ROUNDS.includes(q.stage) && (q.group_id || isAdmin(actor))) {
    let query = db
      .from('pnm_group_members')
      .select('application_id, pnm_groups!inner(cycle_id), applications!inner(status)')
      .eq('stage', q.stage)
      .eq('pnm_groups.cycle_id', q.cycle_id)
    if (q.group_id) query = query.eq('group_id', q.group_id)
    const { data, error } = await query
    if (error) throw new Error(`queue read failed: ${error.message}`)
    return (data ?? [])
      .filter((r: any) => ACTIVE(r.applications?.status))
      .map((r: any) => r.application_id as string)
  }

  // Admin, any other round: everyone active in it.
  if (isAdmin(actor)) {
    const { data, error } = await db
      .from('applications')
      .select('id, status')
      .eq('cycle_id', q.cycle_id)
      .eq('stage', q.stage)
    if (error) throw new Error(`queue read failed: ${error.message}`)
    return (data ?? []).filter((r) => ACTIVE(r.status)).map((r) => r.id)
  }

  // A member: the candidates assigned to them. Always the caller — the old
  // screen passed its own id, and nothing else was ever meant to be asked for.
  const { data, error } = await db
    .from('review_assignments')
    .select('application_id, applications!inner(cycle_id, status)')
    .eq('reviewer_id', actor.id)
    .eq('stage', q.stage)
    .eq('applications.cycle_id', q.cycle_id)
  if (error) throw new Error(`queue read failed: ${error.message}`)
  return (data ?? [])
    .filter((r: any) => ACTIVE(r.applications?.status))
    .map((r: any) => r.application_id as string)
}

async function inChunks<T>(ids: string[], read: (batch: string[]) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const results = await Promise.all(chunks(ids).map((batch) => read(batch)))
  const rows: T[] = []
  for (const { data, error } of results) {
    if (error) throw new Error(`queue detail read failed: ${error.message}`)
    rows.push(...(data ?? []))
  }
  return rows
}

interface AppRow {
  id: string
  applicant_id: string | null
  cycle_id: string
  pool: string
  grad_year: number
  standing: string
  majors: string
  minor: string | null
  gpa: string | number
  gpa_type: string
  hear_about: string[] | null
  stage: Stage
  status: string
  submitted_at: string | null
  first_name: string
  last_name: string
  full_name: string
  email: string
  phone: string | null
}

interface DocRow {
  application_id: string
  kind: DocumentKind
  storage_path: string
  sync_status: string
}

/**
 * The caller's grading queue for one round of one cycle (staff only), in the
 * shape the grading screen renders.
 */
export async function gradingQueue(env: Bindings, actor: Actor, q: QueueQuery) {
  requireStaff(actor)
  const db = serviceClient(env)

  const { data: cycle, error: cycleErr } = await db
    .from('cycles')
    .select('current_stage, applications_close_at')
    .eq('id', q.cycle_id)
    .maybeSingle()
  if (cycleErr) throw new Error(`cycle read failed: ${cycleErr.message}`)
  if (!cycle) throw notFound('cycle not found')

  const ids = [...new Set(await queueApplicationIds(env, actor, q))]
  if (ids.length === 0) return []

  const [apps, assignments, responses, docs] = await Promise.all([
    inChunks<AppRow>(ids, (b) =>
      db
        .from('applications')
        .select('id, applicant_id, cycle_id, pool, grad_year, standing, majors, minor, gpa, gpa_type, hear_about, stage, status, submitted_at, first_name, last_name, full_name, email, phone')
        .in('id', b),
    ),
    inChunks<{ application_id: string; reviewer_id: string }>(ids, (b) =>
      db.from('review_assignments').select('application_id, reviewer_id').eq('stage', q.stage).in('application_id', b),
    ),
    inChunks<{ application_id: string; answer: unknown; question: { id: string; prompt: string; position: number } | null }>(ids, (b) =>
      db.from('application_responses').select('application_id, answer, question:questions(id, prompt, position)').in('application_id', b) as any,
    ),
    inChunks<DocRow>(ids, (b) =>
      db.from('documents').select('application_id, kind, storage_path, sync_status').in('application_id', b),
    ),
  ])

  // Every application here is in q.cycle_id, so the cycle read above is each
  // one's own cycle — the one namesVisible must be judged by.
  const facts = cycle as CycleFacts
  const showNames = namesVisible(actor, facts)

  const docsByApp = new Map<string, Partial<Record<DocumentKind, DocRow>>>()
  for (const d of docs) {
    const byKind = docsByApp.get(d.application_id) ?? {}
    byKind[d.kind] = d
    docsByApp.set(d.application_id, byKind)
  }

  /** The one resume and the headshot this caller sees for `app`, if any. */
  const chosenDocs = new Map<string, { resume?: DocRow; headshot?: DocRow }>()
  const toSign: string[] = []
  for (const app of apps) {
    const byKind = docsByApp.get(app.id) ?? {}
    // A row counts only if it sits in this application's own folders (so a row
    // written before paths were checked can't lend out another file) and the
    // caller may see its kind in this cycle.
    const usable = (d?: DocRow) =>
      d && storagePathBelongsTo(d.storage_path, d.kind, app) && documentVisibleTo(actor, d, app, facts)
        ? d
        : undefined
    const resume = showNames
      ? usable(byKind.resume) ?? usable(byKind.name_blocked_resume)
      : usable(byKind.name_blocked_resume)
    const headshot = usable(byKind.headshot)
    chosenDocs.set(app.id, { resume, headshot })
    for (const d of [resume, headshot]) if (d) toSign.push(d.storage_path)
  }
  const signed = await signObjects(env, [...new Set(toSign)])

  const assignedByApp = new Map<string, string[]>()
  for (const a of assignments) {
    assignedByApp.set(a.application_id, [...(assignedByApp.get(a.application_id) ?? []), a.reviewer_id])
  }

  const responsesByApp = new Map<string, { prompt_id: string; prompt: string; answer: unknown; position: number }[]>()
  for (const r of responses) {
    if (!r.question) continue
    const list = responsesByApp.get(r.application_id) ?? []
    list.push({ prompt_id: r.question.id, prompt: r.question.prompt, answer: r.answer, position: r.question.position })
    responsesByApp.set(r.application_id, list)
  }

  return apps.map((r) => {
    const displayCode = `Candidate ${r.id.slice(-4).toUpperCase()}`
    const { resume, headshot } = chosenDocs.get(r.id) ?? {}
    return {
      id: r.id,
      // The application id stands in for the applicant's: staff never need the
      // account behind a candidate, and a blind round must not hand it out.
      applicant_id: r.id,
      display_code: displayCode,
      full_name: showNames ? r.full_name || displayCode : displayCode,
      first_name: showNames ? r.first_name : undefined,
      last_name: showNames ? r.last_name : undefined,
      email: showNames ? r.email : '',
      phone: showNames ? r.phone ?? undefined : undefined,
      names_visible: showNames,
      grad_year: r.grad_year,
      standing: r.standing,
      major: r.majors || 'Undeclared',
      majors: r.majors,
      minor: r.minor,
      gpa: Number(r.gpa),
      gpa_type: r.gpa_type,
      hear_about: r.hear_about ?? [],
      submitted_at: r.submitted_at,
      stage: r.stage,
      status: r.status,
      resume_url: resume ? signed[resume.storage_path] ?? '' : '',
      resume_sync_status: resume?.sync_status,
      resume_is_name_blocked: resume?.kind === 'name_blocked_resume',
      headshot_url: headshot ? signed[headshot.storage_path] : undefined,
      responses: (responsesByApp.get(r.id) ?? [])
        .sort((a, b) => a.position - b.position)
        .map(({ position: _p, ...rest }) => rest),
      assigned_reviewer_ids: assignedByApp.get(r.id) ?? [],
    }
  })
}

/** The caller's own reviews, optionally for one round (staff only). */
export async function myReviews(env: Bindings, actor: Actor, stage?: Stage) {
  requireStaff(actor)
  let query = serviceClient(env)
    .from('reviews')
    .select('id, application_id, reviewer_id, stage, scores, note_fields, submitted_at')
    .eq('reviewer_id', actor.id)
  if (stage) query = query.eq('stage', stage)
  const { data, error } = await query
  if (error) throw new Error(`reviews read failed: ${error.message}`)
  return (data ?? []).map((r) => ({
    ...r,
    scores: r.scores ?? {},
    note_fields: r.note_fields ?? {},
    submitted_at: r.submitted_at ?? null,
  }))
}
