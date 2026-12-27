import { ApiError, apiGet } from './api'
import type { User } from '../types'

/**
 * What asking for a signed-in account's profile came to. `rejected` is the
 * server saying no, which ends the session on screen. `unreachable` says
 * nothing about the account, so nobody is signed out over it.
 */
export type ProfileResult = { user: User } | 'rejected' | 'unreachable'

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Reads the profile row for a signed-in account.
 *
 * Retries briefly: the row is written by a trigger on `auth.users`, and on a
 * fresh signup the first read can land before that trigger's transaction is
 * visible. A network blip or a 5xx is worth another try too.
 */
export async function loadProfile(accessToken: string, wait = pause): Promise<ProfileResult> {
  const attempts = 3
  let missing = false
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await wait(250 * i)
    try {
      // The session's own token: this can run during onAuthStateChange, where
      // asking supabase-js for the session again would deadlock.
      return { user: await apiGet<User>('/api/me', { token: accessToken }) }
    } catch (err) {
      const status = err instanceof ApiError ? err.status : null
      if (status === 401 || status === 403) return 'rejected'
      missing = status === 404
    }
  }
  return missing ? 'rejected' : 'unreachable'
}
