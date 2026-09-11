import crypto from 'node:crypto'
import { app } from '../../index'

/**
 * Shared scaffolding for route tests that run the Worker in-process against a
 * stubbed PostgREST. Not a test file itself (no .test.ts suffix), so the runner
 * only loads it through the suites that import it.
 */

export const JWT_SECRET = 'super-secret-jwt-key-for-test-suite-only-12345'
export const SERVICE_KEY = 'service-role-key'

export const ENV = {
  SUPABASE_URL: 'https://stub.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_JWT_SECRET: JWT_SECRET,
  ALLOWED_ORIGINS: '',
}

export interface UserRow {
  id: string
  role: 'admin' | 'member' | 'applicant'
  is_active: boolean
}

export const user = (role: UserRow['role'], is_active = true): UserRow => ({
  id: crypto.randomUUID(),
  role,
  is_active,
})

/** An HS256 access token for `userId`, signed the way the auth middleware verifies. */
export function makeToken(userId: string): string {
  const b64 = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString('base64url')
  const h = b64({ alg: 'HS256', typ: 'JWT' })
  const p = b64({
    aud: 'authenticated',
    sub: userId,
    role: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 3600,
  })
  const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${h}.${p}`).digest('base64url')
  return `${h}.${p}.${sig}`
}

/**
 * Answer a PostgREST request the way supabase-js expects: a single object when
 * it sent the pgrst.object Accept header (.single()), otherwise an array. A
 * missing single row is PostgREST's 406/PGRST116.
 */
export function pgrst(init: RequestInit | undefined, row: unknown | null): Response {
  const accept = new Headers(init?.headers).get('Accept') || ''
  const wantsObject = accept.includes('pgrst.object')
  if (wantsObject && row === null) {
    return pgrstError(406, { code: 'PGRST116', message: 'no rows' })
  }
  const body = wantsObject ? row : row === null ? [] : Array.isArray(row) ? row : [row]
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

export function pgrstError(status: number, body: { code: string; message: string }): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/** The value of an `eq.` filter on `column` in a PostgREST URL, if present. */
export function eqFilter(url: string, column: string): string | undefined {
  return new URL(url).searchParams.get(column)?.replace(/^eq\./, '')
}

/** Answers the actor lookup (data/users.findActorRow) from a fixed set of users. */
export function answerUsers(url: string, init: RequestInit | undefined, users: UserRow[]): Response {
  const id = eqFilter(url, 'id')
  return pgrst(init, users.find((u) => u.id === id) ?? null)
}

/** Call the Worker as `userId` (or anonymously with null). */
export function call(
  method: string,
  path: string,
  userId: string | null,
  body?: unknown,
): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (userId) headers.authorization = `Bearer ${makeToken(userId)}`
  return Promise.resolve(
    app.request(
      path,
      { method, headers, body: body === undefined ? undefined : JSON.stringify(body) },
      ENV,
    ),
  )
}
