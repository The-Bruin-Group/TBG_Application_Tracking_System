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
 * Instantiates an admin Supabase client using the service role key if available.
 */
export function getAdminSupabaseClient(env: Bindings): SupabaseClient {
  const url = getEnvVar(env, 'SUPABASE_URL').trim().replace(/\/+$/, '')
  const key = (
    getEnvVar(env, 'SUPABASE_SERVICE_ROLE_KEY') ||
    getEnvVar(env, 'SUPABASE_ANON_KEY')
  ).trim()

  return createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })
}
