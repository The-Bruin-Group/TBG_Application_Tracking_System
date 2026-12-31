import type { Bindings, DocumentKind, Stage } from '../types'
import type { Actor } from '../authz/actor'
import { notFound } from '../authz/errors'
import {
  documentVisibleTo,
  inRound,
  isAdmin,
  namesVisible,
  ownsApplication,
  requireStaff,
  storagePathBelongsTo,
  type CycleFacts,
} from '../authz/policies'
import { applicantFacingStage } from './autoReject'
import { serviceClient } from './client'
import { signObjects } from './documents'
import { chunks, numericOrNull } from './shape'
import { thumbPath } from './thumbnails'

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

const GROUP_ROUNDS: Stage[] = ['coffee_chat', 'group_showcase']

export interface QueueQuery {
  cycle_id: string
  stage: Stage
  group_id?: string
}

/** Which applications are in the caller's queue — the five cases the screen had. */
async function queueApplicationIds(env: Bindings, actor: Actor, q: QueueQuery, cycleStage: string): Promise<string[]> {
  const db = serviceClient(env)

  // Final round: every active candidate at the final gate, for every grader.
  if (q.stage === 'final_round') {
    // Before the cycle gets there, only someone advanced early would be in it.
    if (!isAdmin(actor) && ['application', 'coffee_chat'].includes(cycleStage)) return []
    const { data, error } = await db
      .from('applications')
      .select('id, status')
      .eq('cycle_id', q.cycle_id)
      // Deciding someone here moves them to Decision at once, which a member
      // would see as them leaving the queue.
      .in('stage', ['group_showcase', 'final_round', ...(isAdmin(actor) ? [] : ['decision'])])
    if (error) throw new Error(`queue read failed: ${error.message}`)
    return (data ?? []).filter((r) => inRound(actor, r.status)).map((r) => r.id)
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
      .filter((r: any) => inRound(actor, r.applications?.status))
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
    return (data ?? []).filter((r) => inRound(actor, r.status)).map((r) => r.id)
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
    .filter((r: any) => inRound(actor, r.applications?.status))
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
  gpa: string | number | null
  gpa_type: string
  hear_about: string[] | null
  stage: Stage
  status: string
  submitted_at: string | null
  first_name: string
  last_name: string
  full_name: string
  email: string
}

interface DocRow {
  application_id: string
  kind: DocumentKind
  storage_path: string
  sync_status: string
}

/**
 * A documents row the caller may be shown for `app`: it must sit in that
 * application's own folders (so a row written before paths were checked can't
 * lend out another file) and its kind must be visible to the caller in the
 * application's cycle.
 */
function usableDoc(actor: Actor, app: { id: string; applicant_id: string | null }, cycle: CycleFacts, d?: DocRow) {
  return d && storagePathBelongsTo(d.storage_path, d.kind, app) && documentVisibleTo(actor, d, app, cycle)
    ? d
    : undefined
}

/**
 * An application's answers, keyed by application.
 *
 * `blind` drops the questions marked not blind-visible. Every structured field
 * on a name-blind surface is filtered one by one — name, email, phone, which
 * resume — but responses are an open set defined by whatever an admin typed
 * into the Designer, so the blinding could not reason about them and a new
 * prompt walked straight past it. The additional-comments prompt is where an
 * applicant writes about an illness, a job, or the club they run.
 */
async function loadResponses(env: Bindings, ids: string[], blind = false) {
  const rows = await inChunks<{ application_id: string; answer: unknown; question: { id: string; prompt: string; position: number; blind_visible: boolean } | null }>(
    ids,
    (b) =>
      serviceClient(env)
        .from('application_responses')
        .select('application_id, answer, question:questions(id, prompt, position, blind_visible)')
        .in('application_id', b) as any,
  )
  const byApp = new Map<string, { prompt_id: string; prompt: string; answer: unknown; position: number }[]>()
  for (const r of rows) {
    if (!r.question) continue
    // Default to hidden when the column is somehow absent: a blind surface
    // failing closed shows one prompt too few, failing open de-anonymises.
    if (blind && r.question.blind_visible !== true) continue
    const list = byApp.get(r.application_id) ?? []
    list.push({ prompt_id: r.question.id, prompt: r.question.prompt, answer: r.answer, position: r.question.position })
    byApp.set(r.application_id, list)
  }
  return (appId: string) =>
    (byApp.get(appId) ?? []).sort((a, b) => a.position - b.position).map(({ position: _p, ...rest }) => rest)
}

async function loadDocs(env: Bindings, ids: string[]) {
  const rows = await inChunks<DocRow>(ids, (b) =>
    serviceClient(env).from('documents').select('application_id, kind, storage_path, sync_status').in('application_id', b),
  )
  const byApp = new Map<string, Partial<Record<DocumentKind, DocRow>>>()
  for (const d of rows) {
    const byKind = byApp.get(d.application_id) ?? {}
    byKind[d.kind] = d
    byApp.set(d.application_id, byKind)
  }
  return (appId: string) => byApp.get(appId) ?? {}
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

  const ids = [...new Set(await queueApplicationIds(env, actor, q, cycle.current_stage))]
  if (ids.length === 0) return []

  // Answers are blinded on the same condition names are, and for the same
  // reason — this queue is name-blind for members during the resume round.
  const blindHere = !namesVisible(actor, cycle as CycleFacts)

  const [candidates, assignments, responsesOf, docsOf] = await Promise.all([
    inChunks<AppRow>(ids, (b) =>
      db
        .from('applications')
        .select('id, applicant_id, cycle_id, pool, grad_year, standing, majors, minor, gpa, gpa_type, hear_about, stage, status, submitted_at, first_name, last_name, full_name, email')
        .in('id', b),
    ),
    inChunks<{ application_id: string; reviewer_id: string }>(ids, (b) =>
      db.from('review_assignments').select('application_id, reviewer_id').eq('stage', q.stage).in('application_id', b),
    ),
    loadResponses(env, ids, blindHere),
    loadDocs(env, ids),
  ])

  // Nobody grades themselves, so their own is not in their queue.
  // In a fixed order: left to the database, a row moves when it is updated, so the
  // order would show a member who had just been decided. Not by name, which a
  // blind round must not give away.
  const apps = candidates.filter((a) => !ownsApplication(actor, a)).sort((a, b) => (a.id < b.id ? -1 : 1))

  // Every application here is in q.cycle_id, so the cycle read above is each
  // one's own cycle — the one namesVisible must be judged by.
  const facts = cycle as CycleFacts
  const showNames = namesVisible(actor, facts)

  /** The one resume and the headshot this caller sees for `app`, if any. */
  const chosenDocs = new Map<string, { resume?: DocRow; headshot?: DocRow }>()
  const toSign: string[] = []
  for (const app of apps) {
    const byKind = docsOf(app.id)
    const usable = (d?: DocRow) => usableDoc(actor, app, facts, d)
    const resume = showNames
      ? usable(byKind.resume) ?? usable(byKind.name_blocked_resume)
      : usable(byKind.name_blocked_resume)
    const headshot = usable(byKind.headshot)
    chosenDocs.set(app.id, { resume, headshot })
    if (resume) toSign.push(resume.storage_path)
    if (headshot) toSign.push(thumbPath(headshot.storage_path))
  }
  const signed = await signObjects(env, [...new Set(toSign)])

  const assignedByApp = new Map<string, string[]>()
  for (const a of assignments) {
    assignedByApp.set(a.application_id, [...(assignedByApp.get(a.application_id) ?? []), a.reviewer_id])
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
      names_visible: showNames,
      grad_year: r.grad_year,
      standing: r.standing,
      major: r.majors || 'Undeclared',
      majors: r.majors,
      minor: r.minor,
      gpa: numericOrNull(r.gpa),
      gpa_type: r.gpa_type,
      hear_about: r.hear_about ?? [],
      submitted_at: r.submitted_at,
      // Members aren't shown who has been accepted or moved on.
      stage: isAdmin(actor) ? r.stage : applicantFacingStage(r.stage, facts.current_stage),
      status: isAdmin(actor) ? r.status : 'in_progress',
      resume_url: resume ? signed[resume.storage_path] ?? '' : '',
      resume_sync_status: resume?.sync_status,
      resume_is_name_blocked: resume?.kind === 'name_blocked_resume',
      headshot_thumb_url: headshot ? signed[thumbPath(headshot.storage_path)] : undefined,
      responses: responsesOf(r.id),
      assigned_reviewer_ids: assignedByApp.get(r.id) ?? [],
    }
  })
}

/** The caller's own reviews, optionally for one round (staff only). */
export async function myReviews(env: Bindings, actor: Actor, stage?: Stage) {
  requireStaff(actor)
  let query = serviceClient(env)
    .from('reviews')
    .select('id, application_id, reviewer_id, stage, scores, note_fields, submitted_at, updated_at')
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

// ---------------------------------------------------------------------------
// The pairwise (resume round) queue
// ---------------------------------------------------------------------------

/**
 * The most comparisons one queue read returns. A member has tens; an admin's
 * "all reviewers" view of a large cycle has tens of thousands, which the old
 * direct read silently cut at PostgREST's 1,000-row cap. Now the cap is
 * explicit and the open comparisons come first.
 */
const PAIRWISE_QUEUE_LIMIT = 1000

/**
 * A pairwise queue for one cycle (staff only): the caller's own comparisons,
 * or — for an admin — one reviewer's (`reviewerId`) or everyone's (null).
 *
 * Candidates carry no names at all, for anyone: this is the name-blind round.
 * Each carries one resume: the name-blocked one, or the named one only where
 * documentVisibleTo allows it (an admin, or a member once the cycle has moved
 * past the resume round).
 */
export async function pairwiseQueue(env: Bindings, actor: Actor, cycleId: string, reviewerId?: string | null) {
  requireStaff(actor)
  const db = serviceClient(env)
  const target = isAdmin(actor) ? reviewerId ?? null : actor.id

  let query = db
    .from('pairwise_comparisons')
    .select('id, cycle_id, reviewer_id, pool, application_a_id, application_b_id, winner_application_id, reason_tags, notes, assigned_at, submitted_at')
    .eq('cycle_id', cycleId)
  if (target) query = query.eq('reviewer_id', target)
  const [{ data: comparisons, error }, { data: cycle, error: cycleErr }] = await Promise.all([
    query
      .order('submitted_at', { ascending: true, nullsFirst: true })
      .order('assigned_at', { ascending: true })
      .limit(PAIRWISE_QUEUE_LIMIT),
    db.from('cycles').select('current_stage, applications_close_at').eq('id', cycleId).maybeSingle(),
  ])
  if (error) throw new Error(`pairwise queue read failed: ${error.message}`)
  if (cycleErr) throw new Error(`cycle read failed: ${cycleErr.message}`)
  if (!cycle) throw notFound('cycle not found')
  if (!comparisons || comparisons.length === 0) return []

  const ids = [...new Set(comparisons.flatMap((c) => [c.application_a_id, c.application_b_id]))]
  const [apps, responsesOf, docsOf] = await Promise.all([
    inChunks<{ id: string; applicant_id: string | null; cohort: string; pool: string; grad_year: number; standing: string; majors: string; gpa: string | number | null; submitted_at: string }>(ids, (b) =>
      db.from('applications').select('id, applicant_id, cohort, pool, grad_year, standing, majors, gpa, submitted_at').in('id', b),
    ),
    // Unconditionally blind, admins included: "Candidates carry no names at
    // all, for anyone" is this queue's whole contract.
    loadResponses(env, ids, true),
    loadDocs(env, ids),
  ])

  const facts = cycle as CycleFacts
  const chosen = new Map<string, DocRow | undefined>()
  for (const app of apps) {
    const byKind = docsOf(app.id)
    chosen.set(app.id, usableDoc(actor, app, facts, byKind.name_blocked_resume) ?? usableDoc(actor, app, facts, byKind.resume))
  }
  const signed = await signObjects(env, [...new Set([...chosen.values()].filter(Boolean).map((d) => d!.storage_path))])

  const summaries = new Map(
    apps.map((a) => {
      const doc = chosen.get(a.id)
      return [
        a.id,
        {
          id: a.id,
          display_code: `Candidate ${a.id.slice(-4).toUpperCase()}`,
          applicant_pool: a.pool,
          standing: a.standing,
          cohort: a.cohort,
          grad_year: a.grad_year,
          major: a.majors || 'Undeclared',
          gpa: numericOrNull(a.gpa),
          name_blocked_resume_url: doc ? signed[doc.storage_path] ?? '#' : '#',
          name_blocked_resume_sync_status: doc?.sync_status,
          responses: responsesOf(a.id),
          submitted_at: a.submitted_at,
        },
      ] as const
    }),
  )

  // Nobody judges a comparison they are in.
  const own = new Set(apps.filter((a) => ownsApplication(actor, a)).map((a) => a.id))
  return comparisons.flatMap((c) => {
    if (c.reviewer_id === actor.id && (own.has(c.application_a_id) || own.has(c.application_b_id))) return []
    const a = summaries.get(c.application_a_id)
    const b = summaries.get(c.application_b_id)
    if (!a || !b) return []
    return [
      {
        comparison: {
          id: c.id,
          reviewer_id: c.reviewer_id,
          stage: 'application',
          pool: c.pool,
          application_a_id: c.application_a_id,
          application_b_id: c.application_b_id,
          winner_application_id: c.winner_application_id ?? null,
          reason_tags: c.reason_tags ?? [],
          notes: c.notes ?? '',
          submitted_at: c.submitted_at ?? null,
        },
        application_a: a,
        application_b: b,
      },
    ]
  })
}
