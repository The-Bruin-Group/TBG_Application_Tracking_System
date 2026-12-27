import { createClient, isAuthRetryableFetchError } from '@supabase/supabase-js'

/**
 * Sign-in, and nothing else.
 *
 * Every read and write goes through the Worker (lib/api), which decides who may
 * do what. The browser keeps Supabase for exactly two things: its auth session
 * (sign in, sign up, the token lib/api forwards) and uploading one file to a URL
 * the Worker has already signed for that object. So this module exports only
 * those — a direct table, function or storage call from a screen cannot even
 * compile. The anon key is meant to be public; it identifies the project and,
 * once RLS denies everything (stage 4), grants nothing.
 */

// Vite statically provides `import.meta.env`; under a plain Node test runner it
// is undefined, so read defensively and fall back to process.env. This lets the
// api modules (which import this file) be imported and unit-tested without Vite.
export const viteEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env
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

const client = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
})

/** Whether an auth call failed on the network rather than being refused. */
export { isAuthRetryableFetchError }

/** The auth session only. `supabase.auth` keeps every existing call site working. */
export const supabase = { auth: client.auth }

/**
 * Upload one file to an object the Worker signed an upload for
 * (/api/documents/upload-url, /api/me/avatar/upload-url). The token names the
 * object, so this can write nowhere else.
 */
export function uploadToSignedUrl(
  bucket: 'documents' | 'avatars',
  path: string,
  token: string,
  file: File,
  options: { contentType: string; cacheControl?: string },
) {
  return client.storage.from(bucket).uploadToSignedUrl(path, token, file, options)
}


