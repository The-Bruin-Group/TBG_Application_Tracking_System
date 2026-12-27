import type { Bindings, ReferralSavePayload } from '../types'
import type { Actor } from '../authz/actor'
import { HttpError, forbidden, notFound } from '../authz/errors'
import { isAdmin, refuseOwnApplication, requireStaff } from '../authz/policies'
import { findApplicationContext, withoutOwn } from './applications'
import { serviceClient } from './client'
import { pick } from './shape'

export interface Referral {
  id: string
  cycle_id: string
  application_id: string
  author_id: string
  body: string
  created_at: string
  updated_at: string
}

/** author_id and cycle_id are never taken from the request — see saveReferral. */
const REFERRAL_WRITABLE = ['application_id', 'body'] as const

/**
 * Write the actor's referral for one candidate (one per candidate per author,
 * any number of candidates — migration 038).
 *
 * Replaces referrals_write_own: staff only, and the referral is always the
 * actor's own. The cycle is taken from the application itself; the request's
 * cycle_id must agree, so a mismatched pair can't file a referral under a
 * cycle the candidate isn't in.
 */
export async function saveReferral(
  env: Bindings,
  actor: Actor,
  input: ReferralSavePayload,
): Promise<Referral> {
  requireStaff(actor)

  const app = await findApplicationContext(env, input.application_id)
  refuseOwnApplication(actor, app)
  if (app.cycle_id !== input.cycle_id) {
    throw new HttpError(422, 'application is not in that cycle')
  }

  const { data, error } = await serviceClient(env)
    .from('referrals')
    .upsert(
      {
        ...pick(input, REFERRAL_WRITABLE),
        cycle_id: app.cycle_id,
        author_id: actor.id,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'application_id,author_id' },
    )
    .select('id, cycle_id, application_id, author_id, body, created_at, updated_at')
    .single()

  if (error) throw new HttpError(422, error.message)
  return data as Referral
}

/**
 * Delete a referral: the author may delete their own, an admin any.
 *
 * The old route filtered a member's delete by author and answered 204 even when
 * that matched nothing, so deleting someone else's referral "succeeded" without
 * deleting. Now the row is looked up first: missing is 404, not yours is 403.
 * Referrals are readable by all staff, so a 403 reveals nothing new.
 */
export async function deleteReferral(env: Bindings, actor: Actor, referralId: string): Promise<void> {
  requireStaff(actor)

  const db = serviceClient(env)
  const { data: existing, error: lookupError } = await db
    .from('referrals')
    .select('id, author_id')
    .eq('id', referralId)
    .maybeSingle()

  if (lookupError) throw new Error(`referral lookup failed: ${lookupError.message}`)
  if (!existing) throw notFound('referral not found')
  if (!isAdmin(actor) && existing.author_id !== actor.id) {
    throw forbidden('only the author or an admin may delete a referral')
  }

  let del = db.from('referrals').delete().eq('id', referralId)
  // Belt and braces for members: the delete itself is scoped to their own row.
  if (!isAdmin(actor)) del = del.eq('author_id', actor.id)

  const { error } = await del
  if (error) throw new HttpError(422, error.message)
}

/**
 * Every referral written in a cycle, newest first, with author names (staff —
 * the "who referred this candidate" view), less any about the member asking.
 */
export async function listReferrals(env: Bindings, actor: Actor, cycleId: string) {
  requireStaff(actor)
  const { data, error } = await serviceClient(env)
    .from('referrals')
    .select('id, cycle_id, application_id, author_id, body, created_at, author:users(full_name)')
    .eq('cycle_id', cycleId)
    .order('created_at', { ascending: false })
  if (error) throw new Error(`referrals read failed: ${error.message}`)
  return withoutOwn(env, actor, data ?? [])
}
