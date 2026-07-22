import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'
import type { Role, User } from '../types'
import { users } from '../mock/data'

/**
 * Stands in for real auth. Today it just holds "who am I" and lets us swap
 * identities from the header. When Supabase Auth lands, this provider keeps its
 * shape — `user` comes from the session instead of a hardcoded pick, and
 * `switchRole` disappears along with the dev-only switcher.
 */

interface SessionValue {
  user: User
  role: Role
  switchRole: (role: Role) => void
}

const SessionContext = createContext<SessionValue | null>(null)

/** First user matching each role — the identity we assume when switching. */
function defaultUserFor(role: Role): User {
  const match = users.find((u) => u.role === role)
  if (!match) throw new Error(`No seeded user with role ${role}`)
  return match
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User>(() => defaultUserFor('admin'))

  const value = useMemo<SessionValue>(
    () => ({
      user,
      role: user.role,
      switchRole: (role) => setUser(defaultUserFor(role)),
    }),
    [user],
  )

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession(): SessionValue {
  const ctx = useContext(SessionContext)
  if (!ctx) throw new Error('useSession must be used inside <SessionProvider>')
  return ctx
}
