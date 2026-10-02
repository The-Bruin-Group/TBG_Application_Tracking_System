import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from '../lib/supabase'
import { ApiError, apiGet } from '../lib/api'
import type { Role, User } from '../types'

/**
 * Real auth, backed by Supabase.
 *
 * `role` comes from the `users` row, never from the client — a signup can ask
 * to be an admin all it likes, the trigger always creates an applicant and
 * ignores the request; a staff role is granted later by an admin. Everything in
 * the UI that keys off `role` is cosmetic anyway; the Worker enforces the same
 * rules independently.
 */

interface SessionValue {
  user: User | null
  role: Role | null
  /** True until we know whether someone is signed in. Avoids a login-page flash. */
  loading: boolean
  isPasswordRecovery: boolean
  /** Re-reads the profile row — call after editing your own name in Settings. */
  refreshProfile: () => Promise<void>
  signIn: (email: string, password: string) => Promise<{ error: string | null }>
  signUp: (input: {
    email: string
    password: string
    firstName: string
    lastName: string
    uclaUid: string
  }) => Promise<{ error: string | null; needsConfirmation: boolean }>
  resetPassword: (email: string) => Promise<{ error: string | null }>
  updatePassword: (password: string) => Promise<{ error: string | null }>
  signOut: () => Promise<void>
}

const SessionContext = createContext<SessionValue | null>(null)

/**
 * Reads the profile row for a signed-in account.
 *
 * Retries briefly: the row is written by a trigger on `auth.users`, and on a
 * fresh signup the first read can land before that trigger's transaction is
 * visible. Returning null there would bounce someone who just signed in
 * straight back to the login screen, which reads as "it didn't work".
 */
async function loadProfile(session: Session, attempts = 3): Promise<User | null> {
  for (let i = 0; i < attempts; i++) {
    try {
      // The session's own token: this runs inside onAuthStateChange, where
      // asking supabase-js for the session again would deadlock.
      return await apiGet<User>('/api/me', { token: session.access_token })
    } catch (err) {
      // 404 is the signup race above; a network blip or a 5xx is worth another
      // try too. Any other 4xx (401: the token is no good) will not change.
      if (err instanceof ApiError && err.status < 500 && err.status !== 404) return null
    }
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 250 * (i + 1)))
  }
  return null
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false)

  useEffect(() => {
    let active = true

    // Existing session on first paint, then keep in step with sign-in/out and
    // token refreshes happening in this or another tab.
    supabase.auth.getSession().then(async ({ data }) => {
      if (!active) return
      setUser(data.session ? await loadProfile(data.session) : null)
      setLoading(false)
    })

    const { data: sub } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (!active) return
      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true)
      }
      setUser(session ? await loadProfile(session) : null)
      setLoading(false)
    })

    return () => {
      active = false
      sub.subscription.unsubscribe()
    }
  }, [])

  const value = useMemo<SessionValue>(
    () => ({
      user,
      role: user?.role ?? null,
      loading,
      isPasswordRecovery,

      refreshProfile: async () => {
        const { data } = await supabase.auth.getSession()
        if (data.session) setUser(await loadProfile(data.session))
      },

      signIn: async (email, password) => {
        const { error } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        })
        return { error: error ? friendlyAuthError(error.message) : null }
      },

      signUp: async ({ email, password, firstName, lastName, uclaUid }) => {
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          // The trigger reads these for the profile row. Role is never taken
          // from here — every signup is an applicant until an admin promotes it.
          options: {
            data: {
              first_name: firstName.trim(),
              last_name: lastName.trim(),
              ucla_uid: uclaUid.trim(),
            },
          },
        })
        if (error) return { error: friendlyAuthError(error.message), needsConfirmation: false }
        return { error: null, needsConfirmation: !data.session }
      },

      resetPassword: async (email: string) => {
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
        })
        return { error: error ? friendlyAuthError(error.message) : null }
      },

      updatePassword: async (password: string) => {
        const { error } = await supabase.auth.updateUser({ password })
        if (!error) {
          setIsPasswordRecovery(false)
        }
        return { error: error ? friendlyAuthError(error.message) : null }
      },

      signOut: async () => {
        try {
          const keysToRemove: string[] = []
          for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i)
            if (key && (key.startsWith('tbg_app_draft_') || key.startsWith('tbg.draft.'))) {
              keysToRemove.push(key)
            }
          }
          for (const key of keysToRemove) {
            localStorage.removeItem(key)
          }
        } catch {
          // ignore storage access restrictions if any
        }
        await supabase.auth.signOut()
        setUser(null)
        setIsPasswordRecovery(false)
      },
    }),
    [user, loading, isPasswordRecovery],
  )

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

/** Supabase's messages are terse and occasionally alarming. Say the useful thing. */
function friendlyAuthError(message: string): string {
  const m = message.toLowerCase()
  if (m.includes('invalid login credentials')) return 'That email and password do not match.'
  if (m.includes('email not confirmed')) return 'Check your email and confirm your address first.'
  if (m.includes('already registered')) return 'An account with that email already exists.'
  if (m.includes('password')) return 'Password must be at least 6 characters.'
  return message
}

export function useSession(): SessionValue {
  const ctx = useContext(SessionContext)
  if (!ctx) throw new Error('useSession must be used inside <SessionProvider>')
  return ctx
}

/**
 * For screens that only ever render behind the auth gate — which is every page
 * inside AppLayout. Saves each one from re-proving that somebody is signed in.
 */
export function useAuthedSession(): SessionValue & { user: User; role: Role } {
  const ctx = useSession()
  if (!ctx.user || !ctx.role) {
    throw new Error('useAuthedSession used outside an authenticated route')
  }
  return ctx as SessionValue & { user: User; role: Role }
}
