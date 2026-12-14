import type { Role, Stage, User } from '../types'
import { apiGet, apiPatch } from '../lib/api'

/**
 * Team and access management.
 *
 * Everyone signs up as an applicant; staff access is granted by an admin raising
 * an existing account's role (`setUserRole`). There is no email allowlist — to
 * make someone staff, you find their existing account with `searchUsers` and
 * promote it.
 */

export interface TeamRow {
  /** `is_active` false is a deactivated account: it cannot sign in, so it is
   * never offered as a reviewer. */
  user: User & { is_active?: boolean }
  assigned: number
  complete: number
}

/** An applicant an admin can promote to staff (see `searchUsers`). */
export interface PromotableUser {
  id: string
  full_name: string | null
  first_name: string | null
  last_name: string | null
  email: string
  ucla_uid: string | null
  /** They also have an application in the active cycle — a conflict of interest the UI warns on. */
  active_application: boolean
}

export async function listTeam(
  cycleId: string | null,
  stage?: Stage | null,
): Promise<TeamRow[]> {
  const params = new URLSearchParams()
  if (cycleId) params.set('cycle_id', cycleId)
  if (stage) params.set('stage', stage)
  return apiGet<TeamRow[]>(`/api/team/members?${params}`)
}

/** Applicants an admin can promote to staff, matched by name or email (admin). */
export async function searchUsers(q: string): Promise<PromotableUser[]> {
  return apiGet<PromotableUser[]>(`/api/team/users/search?q=${encodeURIComponent(q)}`)
}

export async function setUserRole(
  userId: string,
  role: Role,
): Promise<{ error: string | null }> {
  try {
    await apiPatch(`/api/team/roles/${userId}`, { role })
    return { error: null }
  } catch (err: any) {
    return { error: err.message || String(err) }
  }
}

/**
 * Corrects your own name.
 *
 * Goes through a security-definer RPC rather than a direct update, because the
 * only write policy on `users` is admin-only and widening it to "your own row"
 * would also hand over `email` (the allowlist join key) and `ucla_uid` (what
 * links an account to its application). The function touches two columns.
 */
export async function updateOwnName(
  firstName: string,
  lastName: string,
): Promise<{ error: string | null }> {
  try {
    await apiPatch('/api/me/name', { first_name: firstName, last_name: lastName })
    return { error: null }
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Could not save your name.' }
  }
}

/**
 * Admin repair for someone else's name — the invite may have recorded it wrong
 * before the account existed, and the owner may not have signed in yet.
 */
export async function setUserName(
  userId: string,
  firstName: string,
  lastName: string,
): Promise<{ error: string | null }> {
  try {
    await apiPatch(`/api/team/users/${userId}/name`, { first_name: firstName, last_name: lastName })
    return { error: null }
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Could not save the name.' }
  }
}
