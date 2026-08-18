import { createClient } from '@supabase/supabase-js'

/**
 * The one place that knows where the backend lives.
 *
 * The anon key is meant to be public — it identifies the project, it does not
 * grant anything. Every table is behind row-level security, so what this client
 * can read depends entirely on who is signed in. That is why the key can ship
 * in a browser bundle at all.
 */

const url = import.meta.env.VITE_SUPABASE_URL
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

if (!url || !anonKey) {
  throw new Error(
    'Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY. Copy them into frontend/.env.local.',
  )
}

export const supabase = createClient(url, anonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
})
