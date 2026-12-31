import type { Bindings } from '../types'
import type { Actor } from '../authz/actor'
import { notFound } from '../authz/errors'
import { isAdmin, ownsApplication, requireStaff, storagePathBelongsTo } from '../authz/policies'
import { serviceClient } from './client'
import { signObjects } from './documents'
import { chunks, numericOrNull } from './shape'
import { AUTO_REJECT_NOTE_PREFIX, applicantFacingStage } from './autoReject'
import { WITHDRAWN_NOTE } from './applications'
import { thumbPath, withThumbs } from './thumbnails'

/**
 * The Applicants screen and the applicant drawer.
 *
 * Staff see every application in full here, names included — the Applicants
 * screen shows names to members by design (grading and deliberation are where
 * names are blinded, and they don't read this). What a member does NOT get is
 * anyone else's reviews: reviews_own let a member read only their own. Nor who
 * was accepted, rejected or withdrew, nor phone numbers: those are for admins.
 */

const APPLICATION_COLUMNS =
  'id, applicant_id, full_name, first_name, middle_name, last_name, email, phone, grad_year, standing, cohort, pool, majors, minor, gpa, gpa_type, hear_about, stage, status, submitted_at'

/** Rounds whose reviewers are assigned. The first hands out comparisons instead. */
const REVIEWED_ROUNDS: (string | undefined)[] = ['coffee_chat', 'group_showcase']

/**
 * Every application in a cycle with its assigned reviewers and a signed
 * headshot (staff). Essays and resumes load per applicant when the drawer opens.
 */
export async function listApplications(env: Bindings, actor: Actor, cycleId: string) {
  requireStaff(actor)
  const db = serviceClient(env)
  const [{ data: rows, error }, { data: cycle, error: cycleError }] = await Promise.all([
    // By id too: two people of the same name would otherwise change places when one is decided on.
    db.from('applications').select(APPLICATION_COLUMNS).eq('cycle_id', cycleId).order('full_name').order('id'),
    db.from('cycles').select('current_stage').eq('id', cycleId).maybeSingle(),
  ])
  if (error) throw new Error(`applications read failed: ${error.message}`)
  if (cycleError) throw new Error(`cycle read failed: ${cycleError.message}`)
  const cycleStage = cycle?.current_stage as string | undefined
  // Members don't see where they stand themselves, or who has withdrawn.
  const apps = (rows ?? []).filter(
    (a) => isAdmin(actor) || (a.status !== 'withdrawn' && !ownsApplication(actor, a as { applicant_id: string | null })),
  )
  if (apps.length === 0) return []

  const ids = apps.map((a) => a.id as string)
  const batches = chunks(ids)
  // Which were rejected at intake (#171), for the Applicants screen's filter.
  // Admins only: members are not shown decisions here.
  const autoRejectedReads = isAdmin(actor)
    ? Promise.all(
        batches.map((b) =>
          db.from('application_events').select('application_id').like('note', `${AUTO_REJECT_NOTE_PREFIX}%`).in('application_id', b),
        ),
      )
    : Promise.resolve([])
  const [assignments, headshots, autoRejectedRows, reasons] = await Promise.all([
    Promise.all(batches.map((b) => db.from('review_assignments').select('application_id, reviewer_id, stage').in('application_id', b))),
    Promise.all(
      batches.map((b) =>
        db.from('documents').select('application_id, storage_path').eq('kind', 'headshot').eq('sync_status', 'ready').in('application_id', b),
      ),
    ),
    autoRejectedReads,
    isAdmin(actor) ? withdrawalReasons(db, apps) : new Map<string, string>(),
  ])
  const autoRejected = new Set<string>()
  for (const { data, error: e } of autoRejectedRows) {
    if (e) throw new Error(`auto-reject events read failed: ${e.message}`)
    for (const ev of data ?? []) autoRejected.add(ev.application_id as string)
  }

  // A Set: review_assignments is keyed by (application, reviewer, stage), so a
  // reviewer carried across two rounds is two rows and would appear twice.
  const assigned = new Map<string, Set<string>>()
  const assignedThisRound = new Set<string>()
  for (const { data, error: e } of assignments) {
    if (e) throw new Error(`assignments read failed: ${e.message}`)
    for (const a of data ?? []) {
      assigned.set(a.application_id, (assigned.get(a.application_id) ?? new Set()).add(a.reviewer_id))
      if (a.stage === cycleStage) assignedThisRound.add(a.application_id)
    }
  }

  const byId = new Map(apps.map((a) => [a.id as string, a]))
  const usable: { application_id: string; storage_path: string }[] = []
  for (const { data, error: e } of headshots) {
    if (e) throw new Error(`headshots read failed: ${e.message}`)
    for (const d of data ?? []) {
      const app = byId.get(d.application_id)
      if (app && storagePathBelongsTo(d.storage_path, 'headshot', { id: app.id as string, applicant_id: app.applicant_id as string | null })) {
        usable.push(d)
      }
    }
  }
  const signed = await signObjects(env, withThumbs(usable.map((d) => d.storage_path)))
  const headshotOf = new Map(usable.map((d) => [d.application_id, d.storage_path]))

  return apps.map((r) => {
    const headshot = headshotOf.get(r.id as string)
    return {
      ...r,
      major: r.majors,
      gpa: numericOrNull(r.gpa),
      hear_about: r.hear_about ?? [],
      resume_url: '',
      responses: [],
      headshot_url: headshot && signed[headshot],
      headshot_thumb_url: headshot && signed[thumbPath(headshot)],
      assigned_reviewer_ids: [...(assigned.get(r.id as string) ?? [])],
      ...(isAdmin(actor)
        ? {
            // Still rejected, and by intake rather than by the room (#171). One an admin
            // has since reset is no longer auto-rejected, whatever its history says.
            auto_rejected: r.status === 'rejected' && autoRejected.has(r.id as string),
            // The admin home's "Unassigned Candidates" count, person by person.
            needs_reviewer:
              REVIEWED_ROUNDS.includes(cycleStage) &&
              r.stage === cycleStage &&
              r.status === 'in_progress' &&
              !assignedThisRound.has(r.id as string),
            withdrawal_reason: reasons.get(r.id as string),
          }
        : // Everyone reads as undecided, and no further along than the cycle: a
          // decision moves someone on at once, so their round would give it away.
          { status: 'in_progress', stage: applicantFacingStage(r.stage as string, cycleStage), phone: undefined }),
    }
  })
}

/** Why each withdrawn applicant said they left, by application id. Only what they wrote themselves. */
async function withdrawalReasons(db: ReturnType<typeof serviceClient>, apps: { id: unknown; applicant_id: unknown; status: unknown }[]) {
  const applicantOf = new Map(apps.filter((a) => a.status === 'withdrawn').map((a) => [a.id as string, a.applicant_id]))
  const reads = await Promise.all(
    chunks([...applicantOf.keys()]).map((b) =>
      db
        .from('application_events')
        .select('application_id, actor_id, note')
        .eq('to_status', 'withdrawn')
        .in('application_id', b)
        .order('occurred_at'),
    ),
  )
  const reasons = new Map<string, string>()
  for (const { data, error } of reads) {
    if (error) throw new Error(`withdrawal reasons read failed: ${error.message}`)
    // Oldest first, so someone who withdrew twice shows the latest.
    for (const e of data ?? []) {
      const id = e.application_id as string
      if (!e.actor_id || e.actor_id !== applicantOf.get(id)) continue
      if (e.note && e.note !== WITHDRAWN_NOTE) reasons.set(id, e.note as string)
      else reasons.delete(id)
    }
  }
  return reasons
}

/** Staff accounts, for resolving reviewer ids to names (staff). */
export async function listStaffUsers(env: Bindings, actor: Actor) {
  requireStaff(actor)
  const { data, error } = await serviceClient(env)
    .from('users')
    .select('id, full_name, email, role')
    .in('role', ['admin', 'member'])
    .order('full_name')
  if (error) throw new Error(`staff read failed: ${error.message}`)
  return data ?? []
}

/**
 * One application's written answers, in form order: for an admin, or the
 * applicant who wrote them. Members read answers in Compare and Grading, which
 * decide whose and whether they are named. Anyone else gets 404.
 */
export async function applicationResponses(env: Bindings, actor: Actor, appId: string) {
  const db = serviceClient(env)
  const { data: app, error: appErr } = await db.from('applications').select('id, applicant_id').eq('id', appId).maybeSingle()
  if (appErr) throw new Error(`application lookup failed: ${appErr.message}`)
  if (!app || !(isAdmin(actor) || ownsApplication(actor, app))) throw notFound('application not found')

  const { data, error } = await db
    .from('application_responses')
    .select('answer, question:questions(id, prompt, position)')
    .eq('application_id', appId)
  if (error) throw new Error(`responses read failed: ${error.message}`)
  return ((data ?? []) as unknown as { answer: unknown; question: { id: string; prompt: string; position: number } | null }[])
    .filter((r) => r.question)
    .map((r) => ({ prompt_id: r.question!.id, prompt: r.question!.prompt, answer: r.answer, position: r.question!.position }))
    .sort((a, b) => a.position - b.position)
    .map(({ position: _p, ...rest }) => rest)
}

/**
 * The reviews written about one application: all of them for an admin, only
 * the caller's own for a member (the old reviews_own policy). Staff only.
 */
export async function applicationReviews(env: Bindings, actor: Actor, appId: string) {
  requireStaff(actor)
  let query = serviceClient(env)
    .from('reviews')
    .select('id, application_id, reviewer_id, stage, scores, note_fields, submitted_at')
    .eq('application_id', appId)
  if (!isAdmin(actor)) query = query.eq('reviewer_id', actor.id)
  const { data, error } = await query
  if (error) throw new Error(`reviews read failed: ${error.message}`)
  return data ?? []
}
