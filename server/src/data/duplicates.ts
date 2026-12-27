import type { Bindings } from '../types'
import type { Actor } from '../authz/actor'
import { conflict, HttpError, notFound } from '../authz/errors'
import { requireAdmin } from '../authz/policies'
import { findDuplicatePairs, orderedPair } from '../lib/duplicates'
import { serviceClient } from './client'
import { chunks } from './shape'

/**
 * Likely duplicate applicants (#178, admin only).
 *
 * Matches are worked out on every read rather than stored, so one disappears
 * by itself once a phone number or email is corrected. Only an admin's "not a
 * duplicate" is kept.
 */

const DUPLICATE_COLUMNS =
  'id, full_name, first_name, last_name, email, phone, standing, grad_year, majors, stage, status, submitted_at, decision_notified_at, account:users!applications_applicant_id_fkey(email)'

/** Pairs in a cycle that look like one person, strongest match first. */
export async function listDuplicates(env: Bindings, actor: Actor, cycleId: string) {
  requireAdmin(actor)
  const db = serviceClient(env)
  const { data, error } = await db
    .from('applications')
    .select(DUPLICATE_COLUMNS)
    .eq('cycle_id', cycleId)
    .neq('status', 'withdrawn')
  if (error) throw new Error(`duplicate check failed: ${error.message}`)

  const apps = (data ?? []).map(({ account, ...app }) => ({
    ...app,
    account_email: (account as unknown as { email: string } | null)?.email ?? null,
  }))
  const pairs = findDuplicatePairs(apps)
  if (pairs.length === 0) return []

  const dismissed = new Set<string>()
  const reads = await Promise.all(
    chunks([...new Set(pairs.map((p) => p.ids[0]))]).map((ids) =>
      db.from('duplicate_dismissals').select('application_a_id, application_b_id').in('application_a_id', ids),
    ),
  )
  for (const { data: rows, error: e } of reads) {
    if (e) throw new Error(`dismissed duplicates read failed: ${e.message}`)
    for (const r of rows ?? []) dismissed.add(`${r.application_a_id},${r.application_b_id}`)
  }

  const byId = new Map(apps.map((a) => [a.id as string, a]))
  return pairs
    .filter((p) => !dismissed.has(p.ids.join()))
    .map((p) => ({ reasons: p.reasons, applications: p.ids.map((id) => byId.get(id)!) }))
}

/** Both applications, or a refusal: they must exist, differ and share a cycle. */
async function loadPair(env: Bindings, ids: [string, string]) {
  if (ids[0] === ids[1]) throw new HttpError(422, 'choose two different applications')
  const { data, error } = await serviceClient(env)
    .from('applications')
    .select('id, cycle_id, status, decision_notified_at')
    .in('id', ids)
  if (error) throw new Error(`application lookup failed: ${error.message}`)
  const rows = data ?? []
  if (rows.length !== 2) throw notFound('application not found')
  if (rows[0].cycle_id !== rows[1].cycle_id) throw new HttpError(422, 'the applications are from different cycles')
  return new Map(rows.map((r) => [r.id as string, r]))
}

/** Record that two applications are different people, so the pair stops being listed for every admin. */
export async function dismissDuplicate(env: Bindings, actor: Actor, ids: [string, string]) {
  requireAdmin(actor)
  await loadPair(env, ids)
  const [a, b] = orderedPair(...ids)
  const { error } = await serviceClient(env)
    .from('duplicate_dismissals')
    .upsert(
      { application_a_id: a, application_b_id: b, dismissed_by: actor.id },
      { onConflict: 'application_a_id,application_b_id', ignoreDuplicates: true },
    )
  if (error) throw new Error(`dismiss failed: ${error.message}`)
}

/**
 * Keep one application and withdraw the other. Withdrawn, not rejected: the
 * same person is still being considered, and a rejection would email them one.
 * Goes through the same audited change as an applicant's own withdrawal, with
 * the admin as the actor.
 */
export async function keepOneDuplicate(env: Bindings, actor: Actor, input: { keep_id: string; withdraw_id: string }) {
  requireAdmin(actor)
  const pair = await loadPair(env, [input.keep_id, input.withdraw_id])
  const withdraw = pair.get(input.withdraw_id)!
  // Someone else may have settled this pair the other way since it was listed;
  // going ahead would leave the person with no application at all.
  if (pair.get(input.keep_id)!.status === 'withdrawn') {
    throw conflict('The application you are keeping has already been withdrawn. Refresh and look again.')
  }
  if (withdraw.status === 'withdrawn') return
  if (withdraw.status === 'accepted' || withdraw.decision_notified_at) {
    throw conflict('That application already has a decision, so it cannot be withdrawn as a duplicate.')
  }

  const { data: changed, error } = await serviceClient(env).rpc('batch_set_candidate_status_for_actor', {
    p_app_ids: [input.withdraw_id],
    p_status: 'withdrawn',
    p_note: `Withdrawn by an admin as a duplicate of application ${input.keep_id}`,
    p_actor: actor.id,
  })
  if (error) throw new Error(`withdraw failed: ${error.message}`)
  if (changed === 0) throw notFound('application not found')
}
