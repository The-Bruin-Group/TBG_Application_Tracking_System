import { MiddlewareHandler } from 'hono'
import type { AppContext, User } from '../types'
import { tooManyRequests, withinLimit } from './rateLimit'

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
/** How soon an unknown `kid` may fetch the keys again. */
const JWKS_RETRY_MS = 10 * 1000

function envVar(env: AppContext['Bindings'], key: keyof AppContext['Bindings']): string {
  const procEnv = (globalThis as any).process?.env
  return (((env?.[key] as string) || (procEnv && procEnv[key]) || '') as string).trim()
}

/** The token could not be checked, which says nothing about whether it is good. */
class AuthUnavailable extends Error {}

/**
 * Resolve the ES256 public key for a `kid` from the project's JWKS, using the
 * configured SUPABASE_URL — never the token's own `iss`, which an attacker
 * could point at a JWKS they control. Refetches when the cache is stale or the
 * `kid` is unknown, so rotated signing keys are honored, but not for every
 * request: anyone can send a token naming a key that doesn't exist.
 */
async function getEs256VerifyKey(env: AppContext['Bindings'], kid: string): Promise<CryptoKey> {
  const fresh = jwksCache && Date.now() - jwksCache.fetchedAt < JWKS_TTL_MS
  if (fresh && jwksCache!.keysByKid.has(kid)) {
    return jwksCache!.keysByKid.get(kid)!
  }
  if (jwksCache && Date.now() - jwksCache.fetchedAt < JWKS_RETRY_MS) {
    throw new AuthUnavailable(`unknown kid, and the keys were fetched moments ago`)
  }

  const baseUrl = envVar(env, 'SUPABASE_URL').replace(/\/+$/, '')
  if (!baseUrl) {
    throw new Error('SUPABASE_URL not configured for JWKS verification')
  }

  let keys: (JsonWebKey & { kid?: string })[] | undefined
  try {
    const resp = await fetch(`${baseUrl}/auth/v1/.well-known/jwks.json`)
    if (!resp.ok) throw new Error(String(resp.status))
    ;({ keys } = (await resp.json()) as { keys?: (JsonWebKey & { kid?: string })[] })
  } catch (err) {
    throw new AuthUnavailable(`JWKS fetch failed: ${err instanceof Error ? err.message : 'unknown'}`)
  }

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

  // The token says who the caller is, not what they may do: the app role
  // (admin / member / applicant) is read from public.users on every request
  // (authz/actor.ts), so a role change or deactivation applies at once rather
  // than when the token expires. `role` here is Postgres's claim
  // ('authenticated'), not the app role.
  return {
    id: payload.sub,
    role: typeof payload.role === 'string' ? payload.role : undefined,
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
    if (!(await withinLimit(c.env.API_LIMIT, user.id))) return tooManyRequests(c)
    await next()
  } catch (err) {
    // A 401 signs the browser out, so it has to mean the token is bad.
    if (err instanceof AuthUnavailable) {
      console.error('auth: unavailable —', err.message)
      return c.json({ detail: 'Sign-in could not be checked. Try again in a moment.' }, 503)
    }
    // Surface the specific reason to `wrangler tail` (expired / unknown kid /
    // missing config / bad signature) — none of these messages contain secrets
    // or token contents — while the client still gets a generic 401.
    console.warn('auth: rejected token —', err instanceof Error ? err.message : 'unknown')
    return c.json({ detail: 'Invalid or missing authentication token' }, 401)
  }
}
