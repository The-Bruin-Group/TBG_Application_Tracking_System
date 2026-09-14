import type { Bindings, StaffRole, TeamInvitePayload } from '../types'
import type { Actor } from '../authz/actor'
import { forgetActor } from '../authz/actor'
import { HttpError, conflict, notFound } from '../authz/errors'
import { requireAdmin } from '../authz/policies'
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
