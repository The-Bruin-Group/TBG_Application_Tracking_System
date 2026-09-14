import type { Bindings, Role } from '../types'
import { serviceClient } from './client'

export interface ActorRow {
  id: string
  role: Role
  is_active: boolean
}

/**
 * The fields authorization needs about a signed-in user, read from public.users.
 *
 * Deliberately the table and not the token: the role claim minted into the JWT
 * lives until the token expires, so a demoted or deactivated user would keep
 * their access for up to an hour. The row is the truth.
 */
export async function findActorRow(env: Bindings, userId: string): Promise<ActorRow | null> {
  const { data, error } = await serviceClient(env)
    .from('users')
    .select('id, role, is_active')
    .eq('id', userId)
    .maybeSingle()

  if (error) throw new Error(`actor lookup failed: ${error.message}`)
  return (data as ActorRow | null) ?? null
}
