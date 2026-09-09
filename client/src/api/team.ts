import { supabase } from '../lib/supabase'
import type { Role, Stage, User } from '../types'
import { getPairwiseReviewerProgress, getReviewerProgress } from './scoring'

/**
 * Team and access management.
 *
 * Two different lists that are easy to conflate:
 *
 *   - the **roster** is people who already have accounts and a club role
 *   - the **allowlist** is email addresses permitted to get one
 *
 * Someone invited but not yet signed up exists only on the allowlist. Someone
 * who signed up before being invited is an applicant until an admin promotes
 * them. Both are shown, because "I invited them and nothing happened" is
 * otherwise impossible to diagnose.
 */

export interface TeamRow {
  user: User
  assigned: number
  complete: number
}

export interface AllowlistRow {
  email: string
  role: Role
  full_name: string | null
  first_name: string | null
  last_name: string | null
  invited_at: string
  claimed_at: string | null
  note: string | null
}

export async function listTeam(
  cycleId: string | null,
  stage?: Stage | null,
): Promise<TeamRow[]> {
  // Same reason as loadProfile: `avatar_path` only exists once the staff-settings
  // migration has run, and asking for it too early fails the whole query with
  // 42703 — which would empty the roster rather than just hiding photos. Both
  // column lists are literals because supabase-js types the result from them.
  const withAvatar = await supabase
    .from('users')
    .select('id, full_name, first_name, last_name, email, role, avatar_path')
    .in('role', ['admin', 'member'])
    .order('full_name')

  const fallback =
    withAvatar.error?.code === '42703'
      ? await supabase
          .from('users')
          .select('id, full_name, first_name, last_name, email, role')
          .in('role', ['admin', 'member'])
          .order('full_name')
      : null

  const data = (fallback ?? withAvatar).data as User[] | null
  const error = (fallback ?? withAvatar).error

  if (error) throw new Error(error.message)

  // Workload calculation: stage-aware to accurately reflect Round 1 pairwise
  // vs subsequent rubric interview rounds.
  const progressMap = new Map<string, { assigned: number; complete: number }>()

  if (cycleId) {
    if (stage === 'application') {
      try {
        const pairwise = await getPairwiseReviewerProgress(cycleId)
        for (const p of pairwise) {
          progressMap.set(p.reviewer.id, { assigned: p.assigned, complete: p.submitted })
        }
      } catch {
        // Fallback
      }
    } else {
      try {
        const rubric = await getReviewerProgress(cycleId)
        for (const r of rubric) {
          progressMap.set(r.reviewer.id, { assigned: r.assigned, complete: r.complete })
        }
      } catch {
        // Fallback
      }
    }
  }

  return (data ?? []).map((u) => {
    const p = progressMap.get(u.id)
    return {
      user: u as User,
      assigned: p?.assigned ?? 0,
      complete: p?.complete ?? 0,
    }
  })
}

export async function listAllowlist(): Promise<AllowlistRow[]> {
  const { data, error } = await supabase
    .from('staff_allowlist')
    .select('email, role, full_name, first_name, last_name, invited_at, claimed_at, note')
    .order('invited_at', { ascending: false })

  if (error) throw new Error(error.message)
  return (data ?? []) as AllowlistRow[]
}

import { apiPost, apiDelete, apiPatch } from '../lib/api'

export async function inviteStaff(input: {
  email: string
  role: Role
  firstName: string
  lastName: string
}): Promise<{ error: string | null; warning?: string | null }> {
  try {
    // On full success the server returns 204 (undefined here). If the invite was
    // saved but the email could not be sent, it returns 200 with a `warning`.
    const res = await apiPost<{ warning?: string } | undefined>('/api/team/invite', input)
    return { error: null, warning: res?.warning ?? null }
  } catch (err: any) {
    return { error: err.message || String(err) }
  }
}

/**
 * Withdrawing an invitation does not touch an account that already claimed it —
 * removing someone's access is a role change on the roster, which is a separate
 * and more consequential action.
 */
export async function revokeInvite(email: string): Promise<{ error: string | null }> {
  try {
    await apiDelete(`/api/team/invite/${email}`)
    return { error: null }
  } catch (err: any) {
    return { error: err.message || String(err) }
  }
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
  const { error } = await supabase.rpc('update_own_name', {
    p_first: firstName,
    p_last: lastName,
  })
  return { error: error ? error.message : null }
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
  const { error } = await supabase
    .from('users')
    .update({ first_name: firstName.trim(), last_name: lastName.trim() })
    .eq('id', userId)
  return { error: error ? error.message : null }
}
