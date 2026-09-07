import { MiddlewareHandler } from 'hono'
import type { AppContext, User } from '../types'
import { getSupabaseClient } from '../lib/supabase'

function base64UrlDecode(str: string): Uint8Array {
  let base64 = str.replace(/-/g, '+').replace(/_/g, '/')
  while (base64.length % 4 !== 0) {
    base64 += '='
  }
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

/**
 * Supabase signs auth tokens with per-project asymmetric keys (ES256) by
 * default now, though older projects still use the shared HS256 secret. We
 * verify both: HS256 against SUPABASE_JWT_SECRET, ES256 against the project's
 * published JWKS. The public keys are cached in-process and refetched on a
 * cache miss, so key rotation is picked up without a redeploy.
 */
interface JwksCacheEntry {
  keysByKid: Map<string, CryptoKey>
  fetchedAt: number
}
let jwksCache: JwksCacheEntry | null = null
const JWKS_TTL_MS = 10 * 60 * 1000

function envVar(env: AppContext['Bindings'], key: keyof AppContext['Bindings']): string {
  const procEnv = (globalThis as any).process?.env
  return (((env?.[key] as string) || (procEnv && procEnv[key]) || '') as string).trim()
}

/**
 * Resolve the ES256 public key for a `kid` from the project's JWKS, using the
 * configured SUPABASE_URL — never the token's own `iss`, which an attacker
 * could point at a JWKS they control. Refetches when the cache is stale or the
 * `kid` is unknown, so rotated signing keys are honored.
 */
async function getEs256VerifyKey(env: AppContext['Bindings'], kid: string): Promise<CryptoKey> {
  const fresh = jwksCache && Date.now() - jwksCache.fetchedAt < JWKS_TTL_MS
  if (fresh && jwksCache!.keysByKid.has(kid)) {
    return jwksCache!.keysByKid.get(kid)!
  }

  const baseUrl = envVar(env, 'SUPABASE_URL').replace(/\/+$/, '')
  if (!baseUrl) {
    throw new Error('SUPABASE_URL not configured for JWKS verification')
  }

  const resp = await fetch(`${baseUrl}/auth/v1/.well-known/jwks.json`)
  if (!resp.ok) {
    throw new Error(`JWKS fetch failed: ${resp.status}`)
  }
  const { keys } = (await resp.json()) as { keys?: (JsonWebKey & { kid?: string })[] }

  const keysByKid = new Map<string, CryptoKey>()
  for (const jwk of keys ?? []) {
    if (jwk.kty !== 'EC' || !jwk.kid) continue
    const key = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    )
    keysByKid.set(jwk.kid, key)
  }
  jwksCache = { keysByKid, fetchedAt: Date.now() }

  const key = keysByKid.get(kid)
  if (!key) {
    throw new Error(`No JWKS key for kid ${kid}`)
  }
  return key
}

async function verifyAndDecodeJwt(token: string, env: AppContext['Bindings']): Promise<User> {
  const parts = token.split('.')
  if (parts.length !== 3) {
    throw new Error('Invalid JWT structure')
  }

  const [headerB64, payloadB64, signatureB64] = parts

  // Decode header
  let header: { alg?: string; kid?: string }
  try {
    header = JSON.parse(new TextDecoder().decode(base64UrlDecode(headerB64)))
  } catch {
    throw new Error('Invalid JWT header')
  }

  if (header.alg !== 'HS256' && header.alg !== 'ES256') {
    throw new Error('Unsupported JWT algorithm')
  }

  // Decode payload
  let payload: Record<string, unknown>
  try {
    payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(payloadB64)))
  } catch {
    throw new Error('Invalid JWT payload')
  }

  // Verify expiration
  const now = Math.floor(Date.now() / 1000)
  if (typeof payload.exp === 'number' && payload.exp < now) {
    throw new Error('Token expired')
  }

  // Verify sub
  if (!payload.sub || typeof payload.sub !== 'string') {
    throw new Error('Missing sub claim')
  }

  // Verify aud
  if (payload.aud !== 'authenticated') {
    throw new Error('Invalid aud claim')
  }

  // Verify signature — fail closed if the required key material is missing.
  const encoder = new TextEncoder()
  const data = encoder.encode(`${headerB64}.${payloadB64}`) as unknown as BufferSource
  const signature = base64UrlDecode(signatureB64) as unknown as BufferSource

  let valid: boolean
  if (header.alg === 'HS256') {
    const secret = envVar(env, 'SUPABASE_JWT_SECRET')
    if (!secret) {
      throw new Error('Missing JWT secret in environment')
    }
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secret) as unknown as BufferSource,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify'],
    )
    valid = await crypto.subtle.verify('HMAC', key, signature, data)
  } else {
    if (!header.kid) {
      throw new Error('Missing kid for ES256 token')
    }
    const key = await getEs256VerifyKey(env, header.kid)
    valid = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature, data)
  }

  if (!valid) {
    throw new Error('Invalid signature')
  }

  // The custom access token hook mints the application role into
  // app_metadata.user_role. Keep it distinct from the Postgres `role` claim:
  // conflating them makes 'authenticated' look like an app role.
  const appMetadata =
    typeof payload.app_metadata === 'object' && payload.app_metadata !== null
      ? (payload.app_metadata as Record<string, unknown>)
      : {}

  return {
    id: payload.sub,
    role: typeof payload.role === 'string' ? payload.role : undefined,
    appRole: typeof appMetadata.user_role === 'string' ? appMetadata.user_role : undefined,
    email: typeof payload.email === 'string' ? payload.email : undefined,
    aud: typeof payload.aud === 'string' ? payload.aud : 'authenticated',
    exp: typeof payload.exp === 'number' ? payload.exp : undefined,
  }
}

/**
 * Authentication middleware for Hono.
 * Verifies the JWT from the Authorization header and populates user context.
 */
export const authMiddleware: MiddlewareHandler<AppContext> = async (c, next) => {
  const authHeader = c.req.header('Authorization')
  if (!authHeader || !authHeader.toLowerCase().startsWith('bearer ')) {
    return c.json({ detail: 'Invalid or missing authentication token' }, 401)
  }

  const token = authHeader.substring(7).trim()
  if (!token) {
    return c.json({ detail: 'Invalid or missing authentication token' }, 401)
  }

  try {
    const user = await verifyAndDecodeJwt(token, c.env)
    c.set('user', user)
    c.set('token', token)
    await next()
  } catch (err) {
    // Surface the specific reason to `wrangler tail` (expired / unknown kid /
    // missing config / bad signature) — none of these messages contain secrets
    // or token contents — while the client still gets a generic 401.
    console.warn('auth: rejected token —', err instanceof Error ? err.message : 'unknown')
    return c.json({ detail: 'Invalid or missing authentication token' }, 401)
  }
}

/**
 * Resolve the caller's application role.
 *
 * The custom access token hook embeds the role in the JWT, which lets the
 * common case skip a per-request lookup. Tokens minted before the hook shipped
 * carry no such claim, so those fall back to reading public.users — otherwise
 * every unexpired session would be treated as an applicant until it rotated.
 * Drop the fallback once all pre-hook tokens have aged out.
 */
export async function getDbUserRole(c: { env: AppContext['Bindings']; get: (key: 'token' | 'user') => any }): Promise<string | null> {
  const user = c.get('user') as User

  if (user?.appRole) {
    return user.appRole
  }

  if (!user?.id) {
    return null
  }

  const token = c.get('token') as string
  const supabase = getSupabaseClient(c.env, token)

  const { data, error } = await supabase
    .from('users')
    .select('role')
    .eq('id', user.id)
    .maybeSingle()

  if (error || !data) {
    return null
  }
  return data.role
}

/**
 * Middleware ensuring the authenticated user has the 'admin' role in the DB.
 */
export const requireAdminMiddleware: MiddlewareHandler<AppContext> = async (c, next) => {
  const role = await getDbUserRole(c)
  if (role !== 'admin') {
    return c.json({ detail: 'admin only' }, 403)
  }
  await next()
}

/**
 * Middleware ensuring the authenticated user has either 'admin' or 'member' role in the DB.
 */
export const requireStaffMiddleware: MiddlewareHandler<AppContext> = async (c, next) => {
  const role = await getDbUserRole(c)
  if (role !== 'admin' && role !== 'member') {
    return c.json({ detail: 'staff only' }, 403)
  }
  await next()
}
