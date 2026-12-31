import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import { useQueryClient } from '@tanstack/react-query'
import { isAuthRetryableFetchError, supabase } from '../lib/supabase'
import { onRefused, UNREACHABLE } from '../lib/api'
import { loadProfile } from '../lib/profile'
import { cyclesRead } from '../lib/queries'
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
  /** Someone may well be signed in, but the server couldn't be reached to find out who. */
  unreachable: boolean
  isPasswordRecovery: boolean
  /** Re-reads the profile row — call after editing your own name in Settings. */
  refreshProfile: () => Promise<void>
  signIn: (email: string, password: string) => Promise<{ error: string | null }>
  signUp: (input: {
    email: string
    password: string
    firstName: string
    lastName: string
  }) => Promise<{ error: string | null; needsConfirmation: boolean }>
  resetPassword: (email: string) => Promise<{ error: string | null }>
  updatePassword: (password: string) => Promise<{ error: string | null }>
  signOut: () => Promise<void>
}

/** How long "Loading" may last before saying the server can't be reached. */
const GIVE_UP_AFTER_MS = 10_000

const SessionContext = createContext<SessionValue | null>(null)

export function SessionProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  const [unreachable, setUnreachable] = useState(false)
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false)

  // Whose profile is on screen, and whose is loaded or on its way. Supabase
  // repeats SIGNED_IN every time the tab regains focus, so these are what stop
  // the profile, and everything that depends on it, loading again each time.
  const shown = useRef<string | null>(null)
  const wanted = useRef<string | null>(null)
  const latest = useRef(0)

  /** Show nobody: signed out, or not known because the server can't be reached. */
  const showNobody = useCallback((because: 'signed-out' | 'unreachable') => {
    shown.current = null
    wanted.current = null
    setUser(null)
    setUnreachable(because === 'unreachable')
    setLoading(false)
    // What they loaded is not the next person's to see, nor still true by then.
    if (because === 'signed-out') queryClient.clear()
  }, [queryClient])

  /** Bring the screen in line with a session. `reload` re-reads a profile already loaded. */
  const follow = useCallback(
    async (session: Session | null, reload: boolean) => {
      const id = session?.user.id ?? null
      if (id && id === wanted.current && !reload) return
      const load = ++latest.current
      if (!session || !id) return showNobody('signed-out')

      wanted.current = id
      // Every page needs the cycles too. A failure is left for CycleProvider,
      // which asks again once the profile is in.
      if (shown.current !== id) void queryClient.prefetchQuery(cyclesRead(id, session.access_token))
      const result = await loadProfile(session.access_token)
      if (load !== latest.current) return
      if (result === 'rejected') return showNobody('signed-out')
      if (result === 'unreachable') {
        // Someone already working stays signed in with the profile they have.
        if (shown.current !== id) showNobody('unreachable')
        return
      }
      // Someone else signed in from another tab, with no sign-out between.
      if (shown.current && shown.current !== id) queryClient.clear()
      shown.current = id
      setUser(result.user)
      setUnreachable(false)
      setLoading(false)
    },
    [showNobody, queryClient],
  )

  /** Read the stored session and follow it. */
  const start = useCallback(async () => {
    const { data, error } = await supabase.auth.getSession()
    // The session has expired and couldn't be renewed because the network is
    // down. It is still stored, so they are not signed out.
    if (!data.session && isAuthRetryableFetchError(error)) {
      if (!shown.current) showNobody('unreachable')
      return
    }
    await follow(data.session, false)
  }, [follow, showNobody])

  // Supabase alone retries an expired session for up to 30 seconds. If it gets
  // through after this, the app opens by itself.
  useEffect(() => {
    if (!loading) return
    const timer = setTimeout(() => {
      setUnreachable(true)
      setLoading(false)
    }, GIVE_UP_AFTER_MS)
    return () => clearTimeout(timer)
  }, [loading])

  useEffect(() => {
    start().catch(() => {
      if (!shown.current) showNobody('unreachable')
    })

    // Sign-in, sign-out and token refreshes, in this or another tab. Not
    // awaited: Supabase holds its auth lock until this returns, and every API
    // call waits on that lock for its token.
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      // start() covers the first read. This event says null both for "nobody is
      // signed in" and for "couldn't check".
      if (event === 'INITIAL_SESSION') return
      if (event === 'PASSWORD_RECOVERY') setIsPasswordRecovery(true)
      void follow(session, event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED')
    })

    return () => {
      latest.current++
      wanted.current = null
      sub.subscription.unsubscribe()
    }
  }, [start, follow, showNobody])

  // A refusal can mean their role was changed while this tab was open. If so, drop
  // what the old role loaded and show the new one's pages. If not, change nothing:
  // a new `user` would make pages load again, and be refused again.
  useEffect(() => {
    if (!user) return
    let current = true
    let checking = false
    const stop = onRefused(async () => {
      if (checking) return
      checking = true
      try {
        const { data } = await supabase.auth.getSession()
        if (!data.session) return
        const result = await loadProfile(data.session.access_token)
        if (!current || typeof result === 'string') return
        if (result.user.id !== user.id || result.user.role === user.role) return
        queryClient.clear()
        setUser(result.user)
      } finally {
        checking = false
      }
    })
    return () => {
      current = false
      stop()
    }
  }, [user, queryClient])

  const value = useMemo<SessionValue>(
    () => ({
      user,
      role: user?.role ?? null,
      loading,
      unreachable,
      isPasswordRecovery,

      refreshProfile: async () => {
        const { data } = await supabase.auth.getSession()
        if (data.session) await follow(data.session, true)
      },

      signIn: async (email, password) => {
        const { error } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        })
        return { error: error ? friendlyAuthError(error) : null }
      },

      signUp: async ({ email, password, firstName, lastName }) => {
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          // The trigger reads these for the profile row. Role is never taken
          // from here — every signup is an applicant until an admin promotes it.
          options: {
            data: {
              first_name: firstName.trim(),
              last_name: lastName.trim(),
            },
          },
        })
        if (error) return { error: friendlyAuthError(error), needsConfirmation: false }
        return { error: null, needsConfirmation: !data.session }
      },

      resetPassword: async (email: string) => {
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
        })
        return { error: error ? friendlyAuthError(error) : null }
      },

      updatePassword: async (password: string) => {
        const { error } = await supabase.auth.updateUser({ password })
        if (!error) {
          setIsPasswordRecovery(false)
        }
        return { error: error ? friendlyAuthError(error) : null }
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
        await follow(null, false)
        setIsPasswordRecovery(false)
      },
    }),
    [user, loading, unreachable, isPasswordRecovery, follow],
  )

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

/** Supabase's messages are terse and occasionally alarming. Say the useful thing. */
function friendlyAuthError(error: Error): string {
  if (isAuthRetryableFetchError(error)) return UNREACHABLE
  const { message } = error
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
