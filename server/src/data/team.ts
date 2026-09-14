import type { Bindings, StaffRole, TeamInvitePayload } from '../types'
import type { Actor } from '../authz/actor'
import { forgetActor } from '../authz/actor'
import { HttpError, conflict, notFound } from '../authz/errors'
import { requireAdmin, requireStaff } from '../authz/policies'
import { serviceClient } from './client'

/**
 * enforce_staff_email_domain() refuses a staff role for an address outside
 * staff_email_domains (42501, "Staff roles are limited to approved email
 * domains; <email> is not on one."). The route used to look for different
 * wording and code (P0001), so this friendly message was never shown and admins
 * saw the raw Postgres text instead.
 */
function domainRefusal(error: { code?: string; message?: string }): HttpError | null {
  if (error.code === '42501' && /approved email domains/i.test(error.message ?? '')) {
    return new HttpError(422, 'That address is not on an approved club email domain.')
  }
  return null
}

/** Put an address on the staff allowlist (or update its invite). Admin only. */
export async function saveInvite(env: Bindings, actor: Actor, invite: TeamInvitePayload): Promise<void> {
  requireAdmin(actor)

  const { error } = await serviceClient(env)
    .from('staff_allowlist')
    .upsert(
      {
        email: invite.email.toLowerCase(),
        role: invite.role,
        full_name: invite.full_name,
        first_name: invite.first_name,
        last_name: invite.last_name,
        invited_by: actor.id,
        invited_at: new Date().toISOString(),
      },
      { onConflict: 'email' },
    )

  if (error) throw domainRefusal(error) ?? new HttpError(422, error.message)
}

/**
 * Take an address off the allowlist. Admin only. Idempotent: revoking an invite
 * that isn't there leaves the address uninvited, which is what was asked.
 */
export async function revokeInvite(env: Bindings, actor: Actor, email: string): Promise<void> {
  requireAdmin(actor)

  const { error } = await serviceClient(env)
    .from('staff_allowlist')
    .delete()
    .eq('email', email.toLowerCase())

  if (error) throw new HttpError(422, error.message)
}

/**
 * Make a user an admin or a member. Admin only.
 *
 * A user id that matches no one is a 404 — the old route's update matched zero
 * rows and answered 204. The changed user's cached actor is dropped so the new
 * role applies to their next request here (other isolates catch up within the
 * actor cache's 15 seconds).
 */
export async function setStaffRole(env: Bindings, actor: Actor, userId: string, role: StaffRole): Promise<void> {
  requireAdmin(actor)

  const { data, error } = await serviceClient(env)
    .from('users')
    .update({ role })
    .eq('id', userId)
    .select('id')

  if (error) throw lastAdminRefusal(error) ?? domainRefusal(error) ?? new HttpError(422, error.message)
  if (!data || data.length === 0) throw notFound('user not found')

  forgetActor(userId)
}

/**
 * users_keep_an_active_admin (migration 20260911150000) refuses any change that
 * would leave no active admin — demoting the last one, including yourself.
 * 409: the request is fine in principle, just not in the current state.
 */
function lastAdminRefusal(error: { code?: string; message?: string }): HttpError | null {
  if (error.code === '23514' && /active admin must remain/i.test(error.message ?? '')) {
    return conflict("You can't demote the last active admin — promote someone else to admin first.")
  }
  return null
}

// ---------------------------------------------------------------------------
// Reads and names
// ---------------------------------------------------------------------------

/**
 * Every staff account with its grading load for the viewed round (staff):
 * pairwise comparisons in the resume round, rubric assignments after it —
 * from the same progress functions the scoreboard reads.
 */
export async function listTeamMembers(env: Bindings, actor: Actor, cycleId?: string, stage?: string) {
  requireStaff(actor)
  const db = serviceClient(env)
  const { data: users, error } = await db
    .from('users')
    .select('id, full_name, first_name, last_name, email, role, avatar_path')
    .in('role', ['admin', 'member'])
    .order('full_name')
  if (error) throw new Error(`team read failed: ${error.message}`)

  const load = new Map<string, { assigned: number; complete: number }>()
  if (cycleId) {
    const pairwise = stage === 'application'
    const { data, error: progressErr } = await db.rpc(pairwise ? 'pairwise_reviewer_progress' : 'reviewer_progress', {
      p_cycle: cycleId,
      ...(pairwise ? { p_pool: null } : {}),
    })
    // The roster still renders without load numbers, as it did before.
    if (progressErr) console.error('team: progress read failed', progressErr.message)
    for (const p of (data ?? []) as { reviewer_id: string; assigned: number; submitted?: number; complete?: number }[]) {
      load.set(p.reviewer_id, { assigned: p.assigned, complete: (pairwise ? p.submitted : p.complete) ?? 0 })
    }
  }

  return (users ?? []).map((u) => ({
    user: u,
    assigned: load.get(u.id)?.assigned ?? 0,
    complete: load.get(u.id)?.complete ?? 0,
  }))
}

/** The staff allowlist, newest invite first (admin — staff_allowlist_admin_read). */
export async function listAllowlist(env: Bindings, actor: Actor) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env)
    .from('staff_allowlist')
    .select('email, role, full_name, first_name, last_name, invited_at, claimed_at, note')
    .order('invited_at', { ascending: false })
  if (error) throw new Error(`allowlist read failed: ${error.message}`)
  return data ?? []
}

/** A name as update_own_name accepted it: trimmed, a first name, 100 characters each at most. */
function cleanName(first: string, last: string) {
  const f = first.trim()
  const l = last.trim()
  if (!f) throw new HttpError(422, 'first name is required')
  if (f.length > 100 || l.length > 100) throw new HttpError(422, 'name is too long')
  return { first_name: f, last_name: l }
}

/**
 * Correct your own name (staff) — the TypeScript successor to update_own_name,
 * which read auth.uid(). Only the two name columns are written.
 */
export async function updateOwnName(env: Bindings, actor: Actor, first: string, last: string) {
  requireStaff(actor)
  const { error } = await serviceClient(env).from('users').update(cleanName(first, last)).eq('id', actor.id)
  if (error) throw new Error(`name update failed: ${error.message}`)
}

/**
 * Correct someone else's name (admin) — an invite may have recorded it wrong
 * before the account existed. Only the two name columns are written.
 */
export async function setUserName(env: Bindings, actor: Actor, userId: string, first: string, last: string) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).from('users').update(cleanName(first, last)).eq('id', userId).select('id')
  if (error) throw new Error(`name update failed: ${error.message}`)
  if (!data || data.length === 0) throw notFound('user not found')
}
