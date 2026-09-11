import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Bindings } from '../types'

/**
 * The one database client the Worker uses once authorization lives here.
 *
 * It holds the service-role key, so it bypasses every RLS policy: whatever
 * reaches the database through it has already been authorized in TypeScript.
 * That is why only modules under data/ may import this file (enforced by
 * __tests__/architecture.test.ts). A route that wants data calls a data
 * function, which checks the actor before it queries.
 *
 * One client per isolate rather than per request: with no session to persist
 * it carries no per-user state, and reusing it skips rebuilding the PostgREST
 * and Storage clients on every call.
 */
let cached: { key: string; client: SupabaseClient } | null = null

function readEnv(env: Bindings, key: 'SUPABASE_URL' | 'SUPABASE_SERVICE_ROLE_KEY'): string {
  const procEnv = (globalThis as any).process?.env
  return ((env[key] as string) || (procEnv && procEnv[key]) || '').trim()
}

export function serviceClient(env: Bindings): SupabaseClient {
  const url = readEnv(env, 'SUPABASE_URL').replace(/\/+$/, '')
  const key = readEnv(env, 'SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !key) {
    throw new Error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not configured')
  }

  const cacheKey = `${url}|${key}`
  if (cached?.key === cacheKey) return cached.client

  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    // Resolve fetch per call, not at construction: the route tests swap
    // globalThis.fetch for a PostgREST stub between cases, and a cached client
    // must follow the swap.
    global: { fetch: (...args: Parameters<typeof fetch>) => fetch(...args) },
  })
  cached = { key: cacheKey, client }
  return client
}
