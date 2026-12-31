import type {
  Bindings,
  DeliberationAdvancePayload,
  DeliberationResetPayload,
  DeliberationStatusPayload,
  Stage,
} from '../types'
import type { Actor } from '../authz/actor'
import { conflict, HttpError, notFound } from '../authz/errors'
import { requireCurrentRound, requirePhase, type RoundPhase } from '../authz/phase'
import { isAdmin, refuseOwnApplication, requireAdmin, requireStaff, storagePathBelongsTo } from '../authz/policies'
import { COHORT_STAGES, STAGE_LABELS, cohortStage, decisionIn, decisionRound, type Decision } from '../lib/stages'
import { withoutOwn } from './applications'
import { serviceClient } from './client'
import { signObjects } from './documents'
import { refusal } from './refusal'
import { chunks } from './shape'
import { thumbPath, withThumbs } from './thumbnails'

/**
 * Advance candidates to a stage (admin only). The actor is recorded against
 * every application in application_events (migration 20260911180000). Returns
 * how many moved: anyone who has left `from_stage`, withdrawn, or otherwise
 * changed since the admin's page loaded is skipped.
 */
export async function advanceCandidates(env: Bindings, actor: Actor, input: DeliberationAdvancePayload): Promise<number> {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).rpc('batch_advance_candidates_for_actor', {
    p_app_ids: input.app_ids,
    p_target_stage: input.target_stage,
    p_actor: actor.id,
    p_from_stage: input.from_stage,
    p_seen: input.seen,
  })
  if (error) throw refusal('advance', error)
  return data as number
}

/**
 * Set candidates' status — a decision (admin only). The actor is recorded.
 * Returns how many changed: anyone withdrawn, or changed since the admin's page
 * loaded, is skipped. For a single candidate that is a 409 that says what they
 * are now, unless it is what was asked for anyway.
 */
export async function setCandidateStatus(env: Bindings, actor: Actor, input: DeliberationStatusPayload): Promise<number> {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).rpc('batch_set_candidate_status_for_actor', {
    p_app_ids: input.app_ids,
    p_status: input.status,
    p_note: input.note,
    p_actor: actor.id,
    p_seen: input.seen,
    p_round: input.round,
  })
  if (error) throw refusal('status change', error)
  if (data === 0 && input.app_ids.length === 1) await refuseChanged(env, input.app_ids[0], input.status)
  return data as number
}

/** Nothing changed for this candidate. Look up why, and say so. */
async function refuseChanged(env: Bindings, appId: string, wanted?: string): Promise<void> {
  const { data: app, error } = await serviceClient(env).from('applications').select('stage, status').eq('id', appId).maybeSingle()
  if (error) throw new Error(`application lookup failed: ${error.message}`)
  if (!app) throw notFound('application not found')
  if (app.status === wanted) return
  if (app.status === 'in_progress') throw conflict(`They are now in the ${STAGE_LABELS[app.stage as Stage]} round.`)
  if (app.status === 'withdrawn') throw conflict('They have withdrawn.')
  throw conflict(`Someone else has already ${app.status} them.`)
}

/**
 * Put one candidate back to in_progress at a stage (admin only). The actor is
 * recorded. A 409 if they have withdrawn and restore_withdrawn is false, or if
 * they have changed since the admin's page loaded.
 */
export async function resetCandidate(env: Bindings, actor: Actor, input: DeliberationResetPayload) {
  requireAdmin(actor)
  const { data: found, error } = await serviceClient(env).rpc('reset_candidate_stage_status_for_actor', {
    p_app_id: input.app_id,
    p_stage: input.stage,
    p_actor: actor.id,
    p_restore_withdrawn: input.restore_withdrawn,
    p_seen: input.seen,
  })
  if (error) throw refusal('reset', error)
  if (!found) await refuseChanged(env, input.app_id)
}

export interface NotifyTarget {
  id: string
  cycle_id: string
  email: string | null
  first_name: string | null
  last_name: string | null
  full_name: string | null
  status: string
  stage: string
  /** Whether they have been emailed this round's decision as it stands now. */
  notified: boolean
  /** What they were emailed, if the round's decision is different now. */
  told_decision: Decision | null
}

/** The applications a round's decision emails are about (admin only). */
export async function loadNotifyTargets(env: Bindings, actor: Actor, appIds: string[], stage: Stage): Promise<NotifyTarget[]> {
  requireAdmin(actor)
  const db = serviceClient(env)
  const [batches, notices] = await Promise.all([
    Promise.all(
      chunks(appIds).map((ids) =>
        db.from('applications').select('id, cycle_id, email, first_name, last_name, full_name, status, stage').in('id', ids),
      ),
    ),
    loadNotices(env, appIds, decisionRound(stage)),
  ])
  return batches.flatMap(({ data, error }) => {
    if (error || !data) throw new HttpError(422, 'Failed to load applications for notification.')
    return data.map((app) => {
      const { notified_at, told_decision } = noticeFor(notices.get(app.id), decisionIn(stage, app))
      return { ...app, notified: notified_at !== null, told_decision }
    })
  })
}

/** The latest email a candidate was sent about a round. */
interface Notice {
  sent_at: string
  /** What it said; null for old emails that left no record of it. */
  decision: Decision | null
  /** They have since been emailed about a later round. */
  superseded: boolean
}

/** Each candidate's latest email about `round`; absent if there was none. */
async function loadNotices(env: Bindings, appIds: string[], round: Stage): Promise<Map<string, Notice>> {
  const db = serviceClient(env)
  const batches = await Promise.all(
    chunks(appIds).map((ids) =>
      db.from('application_notifications').select('application_id, stage, sent_at, decision').in('application_id', ids),
    ),
  )
  const rows = batches.flatMap(({ data, error }) => {
    if (error) throw new Error(`notification read failed: ${error.message}`)
    return data ?? []
  })
  const position = (stage: Stage) => COHORT_STAGES.indexOf(stage)
  const later = new Set(rows.filter((n) => position(n.stage) > position(round)).map((n) => n.application_id as string))
  return new Map(
    rows
      .filter((n) => n.stage === round)
      .map((n) => [n.application_id, { sent_at: n.sent_at, decision: n.decision, superseded: later.has(n.application_id) }]),
  )
}

/**
 * Whether a candidate has been told the round's decision as it stands. If it
 * was corrected after they were emailed they haven't, and `told_decision` is
 * what they were told. An email about a later round settles it: a rejection
 * there doesn't make this round's "advancing" wrong.
 */
function noticeFor(notice: Notice | undefined, decision: Decision | null) {
  if (!notice) return { notified_at: null, told_decision: null }
  if (notice.decision && notice.decision !== decision && !notice.superseded) {
    return { notified_at: null, told_decision: notice.decision }
  }
  return { notified_at: notice.sent_at, told_decision: null }
}

/** A cycle's display name for email copy, with the old fallback. Admin only. */
export async function cycleName(env: Bindings, actor: Actor, cycleId: string): Promise<string> {
  requireAdmin(actor)
  const { data } = await serviceClient(env).from('cycles').select('name').eq('id', cycleId).maybeSingle()
  return (data as { name?: string } | null)?.name || 'TBG Recruitment'
}

/**
 * Record that a round's decision emails went out, with one application_events
 * row per application, attributed to the admin who sent them. The emails are
 * already sent, so a failed write is logged rather than failing the request;
 * false if the round's record is missing, since a second send would repeat them.
 */
export async function recordNotified(
  env: Bindings,
  actor: Actor,
  round: Stage,
  sent: { appId: string; note: string; decision: Decision }[],
): Promise<boolean> {
  requireAdmin(actor)
  if (sent.length === 0) return true
  const db = serviceClient(env)
  const now = new Date().toISOString()

  const { error: recordErr } = await db.from('application_notifications').upsert(
    sent.map((s) => ({ application_id: s.appId, stage: round, sent_at: now, sent_by: actor.id, decision: s.decision })),
    { onConflict: 'application_id,stage' },
  )
  if (recordErr) console.error('Failed to record notifications:', recordErr.message)

  const { error: updateErr } = await db
    .from('applications')
    .update({ decision_notified_at: now })
    .in('id', sent.map((s) => s.appId))
  if (updateErr) console.error('Failed to update decision_notified_at:', updateErr.message)

  const { error: eventErr } = await db.from('application_events').insert(
    sent.map((s) => ({ application_id: s.appId, actor_id: actor.id, note: s.note })),
  )
  if (eventErr) console.error('Failed to insert audit events:', eventErr.message)
  return !recordErr
}

// ---------------------------------------------------------------------------
// Reads for the deliberation screen (admin)
// ---------------------------------------------------------------------------

/**
 * The deliberation roster for a round (admin only): get_stage_deliberation_data,
 * which the browser already preferred, plus each candidate's headshot as a
 * signed URL. The browser's fallback that rebuilt the roster from five direct
 * reads when the function "wasn't there" is gone — it is always there now.
 */
export async function stageDeliberation(env: Bindings, actor: Actor, cycleId: string, stage: Stage) {
  requireAdmin(actor)
  const db = serviceClient(env)
  // The Decision round settles the showcase, so it lists everyone from there,
  // undecided people included, with the scores they were given there.
  const round = decisionRound(stage)
  // This round's flags (#165) are read beside the RPC rather than inside it so
  // the roster function stays as it is. One read per roster load.
  const [{ data, error }, { data: flagRows, error: flagErr }] = await Promise.all([
    db.rpc('get_stage_deliberation_data', { p_cycle: cycleId, p_stage: round }),
    db.from('deliberation_flags').select('application_id').eq('cycle_id', cycleId).eq('stage', round),
  ])
  if (error) throw new Error(`stage deliberation read failed: ${error.message}`)
  if (flagErr) throw new Error(`flag read failed: ${flagErr.message}`)
  const roster = data as {
    candidates?: { application: { id: string; stage: string; status: string; headshot_url?: string; headshot_thumb_url?: string }; flagged?: boolean }[]
  } | null
  const candidates = roster?.candidates ?? []
  if (candidates.length === 0) return roster

  const flagged = new Set((flagRows ?? []).map((f) => f.application_id as string))
  for (const c of candidates) c.flagged = flagged.has(c.application.id)

  const appIds = candidates.map((c) => c.application.id)
  const [notices, headshotBatches] = await Promise.all([
    // Who has been emailed this round's decision, rather than any earlier one's.
    loadNotices(env, appIds, round),
    Promise.all(
      chunks(appIds).map((ids) =>
        db
          .from('documents')
          .select('application_id, kind, storage_path, application:applications(id, applicant_id)')
          .eq('kind', 'headshot')
          .eq('sync_status', 'ready')
          .in('application_id', ids),
      ),
    ),
  ])
  for (const c of candidates) Object.assign(c, noticeFor(notices.get(c.application.id), decisionIn(stage, c.application)))

  // Headshots, one batch. A row still importing has no object to sign and
  // falls through to initials, as before; a row outside its application's
  // folders is never signed.
  const rows: { application_id: string; kind: 'headshot'; storage_path: string; application: { id: string; applicant_id: string | null } | null }[] = []
  for (const { data: docs, error: docErr } of headshotBatches) {
    if (docErr) throw new Error(`headshot read failed: ${docErr.message}`)
    rows.push(...((docs ?? []) as any[]))
  }
  const usable = rows.filter((d) => d.application && storagePathBelongsTo(d.storage_path, 'headshot', d.application))
  const signed = await signObjects(env, withThumbs(usable.map((d) => d.storage_path)))
  const byApp = new Map(usable.map((d) => [d.application_id, d.storage_path]))
  for (const { application } of candidates) {
    const headshot = byApp.get(application.id)
    application.headshot_url = headshot && signed[headshot]
    application.headshot_thumb_url = headshot && signed[thumbPath(headshot)]
  }
  return roster
}

/**
 * One candidate's reviews, answers and resume links (admin only), from
 * get_candidate_deliberation_detail; the resume paths are signed here because
 * Postgres can't mint Storage URLs.
 */
export async function candidateDeliberationDetail(env: Bindings, actor: Actor, appId: string) {
  requireAdmin(actor)
  const db = serviceClient(env)
  const [{ data, error }, { data: app, error: appErr }] = await Promise.all([
    db.rpc('get_candidate_deliberation_detail', { p_app: appId }),
    db.from('applications').select('id, applicant_id').eq('id', appId).maybeSingle(),
  ])
  if (error) throw new Error(`candidate detail read failed: ${error.message}`)
  if (appErr) throw new Error(`application lookup failed: ${appErr.message}`)
  if (!app) throw notFound('application not found')

  const d = (data ?? {}) as { reviews?: unknown[]; responses?: unknown[]; resumePath?: string | null; nameBlockedResumePath?: string | null }
  const resume = d.resumePath && storagePathBelongsTo(d.resumePath, 'resume', app) ? d.resumePath : null
  const blind =
    d.nameBlockedResumePath && storagePathBelongsTo(d.nameBlockedResumePath, 'name_blocked_resume', app)
      ? d.nameBlockedResumePath
      : null
  const signed = await signObjects(env, [resume, blind].filter((p): p is string => !!p))
  return {
    reviews: d.reviews ?? [],
    responses: d.responses ?? [],
    resumeUrl: resume ? signed[resume] ?? null : null,
    nameBlockedResumeUrl: blind ? signed[blind] ?? null : null,
  }
}

/**
 * Yes and No votes per candidate for one round (admin only: members see their own
 * vote and nobody else's). Candidates with none are left out. The Decision round
 * has no vote of its own: it settles the showcase's.
 */
export async function deliberationVoteTally(env: Bindings, actor: Actor, cycleId: string, stage: Stage) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).rpc('deliberation_vote_tally', { p_cycle: cycleId, p_stage: decisionRound(stage) })
  if (error) throw new Error(`deliberation votes read failed: ${error.message}`)
  return withoutOwn(env, actor, (data ?? []) as unknown[])
}

/**
 * Move one candidate from `fromStage` to the cohort round after it (admin
 * only), through the same recorded transition as a batch advance. The round
 * comes from the page the admin was looking at, not from the database: reading
 * it here would let a second click move them on a second round.
 */
export async function advanceToNextRound(
  env: Bindings,
  actor: Actor,
  appId: string,
  { from_stage: fromStage, seen }: Pick<DeliberationAdvancePayload, 'from_stage' | 'seen'>,
): Promise<Stage | null> {
  requireAdmin(actor)
  const next = COHORT_STAGES[COHORT_STAGES.indexOf(cohortStage(fromStage)) + 1]
  if (!next) return null
  const moved = await advanceCandidates(env, actor, { app_ids: [appId], target_stage: next, from_stage: fromStage, seen })
  if (moved === 0) await refuseChanged(env, appId)
  return next
}

// ---------------------------------------------------------------------------
// Deliberation votes
// ---------------------------------------------------------------------------

/**
 * Cast, change or remove (null) the caller's own Yes/No vote on a candidate for
 * a round (staff). Any old 1-5 `score` on the same row is left as it is (#198).
 *
 * The TypeScript successor to the deliberation_votes policies and the
 * protect_deliberation_vote_phase trigger (dropped in stage 3d), so these
 * checks are the ones that hold:
 *   - the voter is always the caller (the browser used to send user_id);
 *   - the cycle is the application's own, never taken from the request;
 *   - Group Showcase and Final Round are one round, so they share one vote, and
 *     a vote during the Decision round is about that round too;
 *   - nobody votes on their own application;
 *   - members vote only on the round being deliberated; admins any time.
 */
export async function castVote(
  env: Bindings,
  actor: Actor,
  input: { application_id: string; stage: Stage; vote: 'yes' | 'no' | null },
) {
  requireStaff(actor)
  const db = serviceClient(env)
  const { data: app, error } = await db
    .from('applications')
    .select('id, cycle_id, applicant_id, cycle:cycles(current_stage, current_phase)')
    .eq('id', input.application_id)
    .maybeSingle()
  if (error) throw new Error(`application lookup failed: ${error.message}`)
  if (!app) throw notFound('application not found')
  const cycle = (app as unknown as { cycle: { current_stage: Stage; current_phase: RoundPhase } }).cycle
  refuseOwnApplication(actor, app as { applicant_id: string | null })
  const round = decisionRound(input.stage)
  if (!isAdmin(actor)) {
    requireCurrentRound({ current_stage: decisionRound(cycle.current_stage) }, round, 'Votes')
    requirePhase(cycle, ['deliberation'], 'deliberation votes')
  }

  const { data: vote, error: voteErr } = await db
    .from('deliberation_votes')
    .upsert(
      {
        cycle_id: app.cycle_id,
        application_id: input.application_id,
        user_id: actor.id,
        stage: round,
        vote: input.vote,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'application_id,user_id,stage' },
    )
    .select('id, cycle_id, application_id, user_id, stage, vote, created_at, updated_at')
    .single()
  if (voteErr) throw new Error(`vote failed: ${voteErr.message}`)
  return vote
}

/**
 * Flag or unflag a candidate for one round's deliberation (#165, admin only).
 *
 * The round is the one the roster reads, so Final Round, Group Showcase and the
 * Decision round that settles them share one flag. The cycle is the application's own, never
 * the request's. A change is recorded in application_events (stage and status
 * untouched, so only the note says what happened); setting a flag that is
 * already set, or clearing one that isn't, changes nothing and records
 * nothing. Returns whether the candidate is flagged afterwards.
 */
export async function setFlag(
  env: Bindings,
  actor: Actor,
  appId: string,
  input: { stage: Stage; flagged: boolean },
): Promise<{ flagged: boolean }> {
  requireAdmin(actor)
  const db = serviceClient(env)
  const stage = decisionRound(input.stage)
  const { data: app, error } = await db.from('applications').select('id, cycle_id').eq('id', appId).maybeSingle()
  if (error) throw new Error(`application lookup failed: ${error.message}`)
  if (!app) throw notFound('application not found')

  let changed: boolean
  if (input.flagged) {
    const { data, error: insErr } = await db
      .from('deliberation_flags')
      .upsert(
        { cycle_id: app.cycle_id, application_id: appId, stage, flagged_by: actor.id },
        { onConflict: 'application_id,stage', ignoreDuplicates: true },
      )
      .select('id')
    if (insErr) throw new Error(`flag failed: ${insErr.message}`)
    changed = (data ?? []).length > 0
  } else {
    const { data, error: delErr } = await db
      .from('deliberation_flags')
      .delete()
      .eq('application_id', appId)
      .eq('stage', stage)
      .select('id')
    if (delErr) throw new Error(`unflag failed: ${delErr.message}`)
    changed = (data ?? []).length > 0
  }

  if (changed) {
    const { error: evErr } = await db.from('application_events').insert({
      application_id: appId,
      actor_id: actor.id,
      note: `${input.flagged ? 'flagged' : 'unflagged'} in ${stage} deliberation`,
    })
    if (evErr) throw new Error(`flag event failed: ${evErr.message}`)
  }
  return { flagged: input.flagged }
}

/** The caller's own votes in a cycle (staff) — votes are secret from other members. */
export async function myVotes(env: Bindings, actor: Actor, cycleId: string) {
  requireStaff(actor)
  const { data, error } = await serviceClient(env)
    .from('deliberation_votes')
    .select('id, cycle_id, application_id, user_id, stage, vote, created_at, updated_at')
    .eq('cycle_id', cycleId)
    .eq('user_id', actor.id)
  if (error) throw new Error(`votes read failed: ${error.message}`)
  return data ?? []
}
