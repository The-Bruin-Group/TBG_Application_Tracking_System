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

export interface OwnProfile {
  id: string
  full_name: string
  first_name: string
  last_name: string
  email: string
  role: Role
  avatar_path: string | null
}

/**
 * The signed-in user's own profile, for the session. `userId` comes from the
 * verified token, so there is no one else's row this could return — the old
 * users_read policy's `id = auth.uid()` branch. Null only in the moment after
 * signup before handle_new_user's row is visible; the client retries on 404.
 */
export async function findOwnProfile(env: Bindings, userId: string): Promise<OwnProfile | null> {
  const { data, error } = await serviceClient(env)
    .from('users')
    .select('id, full_name, first_name, last_name, email, role, avatar_path')
    .eq('id', userId)
    .maybeSingle()

  if (error) throw new Error(`profile lookup failed: ${error.message}`)
  return (data as OwnProfile | null) ?? null
}

/** The UCLA UID on an account, or null for one created before sign-up asked for it. */
export async function findUclaUid(env: Bindings, userId: string): Promise<string | null> {
  const { data, error } = await serviceClient(env)
    .from('users')
    .select('ucla_uid')
    .eq('id', userId)
    .maybeSingle()

  if (error) throw new Error(`UCLA UID lookup failed: ${error.message}`)
  return (data?.ucla_uid as string | null | undefined) ?? null
}
