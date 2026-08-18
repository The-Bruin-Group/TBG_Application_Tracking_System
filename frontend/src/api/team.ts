import { supabase } from '../lib/supabase'
import type { Role, User } from '../types'
import { getReviewerProgress } from './scoring'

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
  invited_at: string
  claimed_at: string | null
  note: string | null
}

export async function listTeam(cycleId: string | null): Promise<TeamRow[]> {
  const { data, error } = await supabase
    .from('users')
    .select('id, full_name, email, role')
    .in('role', ['admin', 'member'])
    .order('full_name')

  if (error) throw new Error(error.message)

  // Workload comes from the same server-side calculation the scoreboard uses,
  // so the two screens cannot report different numbers for the same person.
  let progress: Awaited<ReturnType<typeof getReviewerProgress>> = []
  if (cycleId) {
    try {
      progress = await getReviewerProgress(cycleId)
    } catch {
      progress = []
    }
  }

  return (data ?? []).map((u) => {
    const p = progress.find((row) => row.reviewer.id === u.id)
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
    .select('email, role, full_name, invited_at, claimed_at, note')
    .order('invited_at', { ascending: false })

  if (error) throw new Error(error.message)
  return (data ?? []) as AllowlistRow[]
}

export async function inviteStaff(input: {
  email: string
  role: Role
  fullName: string
}): Promise<{ error: string | null }> {
  const { error } = await supabase.from('staff_allowlist').upsert(
    {
      email: input.email.trim().toLowerCase(),
      role: input.role,
      full_name: input.fullName.trim() || null,
    },
    { onConflict: 'email' },
  )
  if (!error) return { error: null }

  // The domain rule, when configured, refuses off-domain addresses outright.
  if (error.code === '42501') {
    return { error: 'That address is not on an approved club email domain.' }
  }
  return { error: error.message }
}

/**
 * Withdrawing an invitation does not touch an account that already claimed it —
 * removing someone's access is a role change on the roster, which is a separate
 * and more consequential action.
 */
export async function revokeInvite(email: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from('staff_allowlist').delete().eq('email', email)
  return { error: error ? error.message : null }
}

export async function setUserRole(
  userId: string,
  role: Role,
): Promise<{ error: string | null }> {
  const { error } = await supabase.from('users').update({ role }).eq('id', userId)
  if (!error) return { error: null }
  if (error.code === '42501') {
    return { error: 'That address is not on an approved club email domain.' }
  }
  return { error: error.message }
}
