import { createClient } from '@supabase/supabase-js'

/**
 * The one place that knows where the backend lives.
 *
 * The anon key is meant to be public — it identifies the project, it does not
 * grant anything. Every table is behind row-level security, so what this client
 * can read depends entirely on who is signed in. That is why the key can ship
 * in a browser bundle at all.
 */

// Vite statically provides `import.meta.env`; under a plain Node test runner it
// is undefined, so read defensively and fall back to process.env. This lets the
// api modules (which import this file) be imported and unit-tested without Vite.
const viteEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env
const nodeEnv = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
const rawUrl = viteEnv?.VITE_SUPABASE_URL ?? nodeEnv?.VITE_SUPABASE_URL
const anonKey = viteEnv?.VITE_SUPABASE_ANON_KEY ?? nodeEnv?.VITE_SUPABASE_ANON_KEY

if (!rawUrl || !anonKey) {
  throw new Error(
    'Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY. Copy them into client/.env.local.',
  )
}

/**
 * This must be the project root (https://<ref>.supabase.co) — supabase-js
 * appends its own `/auth/v1` and `/rest/v1` paths. Pasting the PostgREST URL
 * from the dashboard (…/rest/v1/) or leaving a trailing slash produces a double
 * path the API gateway rejects with the opaque "Invalid path specified in
 * request URL". Normalize both so that mistake can't reach the wire.
 */
export const supabaseUrl = rawUrl.trim().replace(/\/(rest|auth)\/v1\/?$/, '').replace(/\/+$/, '')
export const supabaseAnonKey = anonKey

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
})


