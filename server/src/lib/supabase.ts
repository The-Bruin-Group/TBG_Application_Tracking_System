import { createClient, SupabaseClient } from '@supabase/supabase-js'
import type { Bindings } from '../types'

function getEnvVar(env: Bindings, key: keyof Bindings): string {
  const procEnv = (globalThis as any).process?.env
  return (env[key] as string) || (procEnv && procEnv[key]) || ''
}

/**
 * Instantiates a Supabase client with the caller's Bearer JWT for transaction impersonation.
 * This ensures that PostgREST and Postgres RLS policies evaluate `auth.uid()` as the caller.
 */
export function getSupabaseClient(env: Bindings, token?: string): SupabaseClient {
  const url = getEnvVar(env, 'SUPABASE_URL').trim().replace(/\/+$/, '')
  const key = getEnvVar(env, 'SUPABASE_ANON_KEY').trim()

  const headers: Record<string, string> = {}
  if (token) {
    headers.Authorization = `Bearer ${token}`
  }

  return createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      headers,
    },
  })
}

/**
 * Instantiates a Supabase client with the SERVICE ROLE key — full access,
 * bypasses RLS. For privileged server-side cleanup only (e.g. purging a deleted
 * applicant's storage blobs that the applicant cannot remove themselves). Never
 * expose this client or its key to the browser. Throws if the key is unset so a
 * misconfigured Worker fails loudly rather than silently skipping the cleanup.
 */
export function getSupabaseServiceClient(env: Bindings): SupabaseClient {
  const url = getEnvVar(env, 'SUPABASE_URL').trim().replace(/\/+$/, '')
  const key = getEnvVar(env, 'SUPABASE_SERVICE_ROLE_KEY').trim()
  if (!key) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY not configured')
  }

  return createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })
}
