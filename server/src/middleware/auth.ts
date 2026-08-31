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

async function verifyAndDecodeJwt(token: string, secret?: string): Promise<User> {
  const parts = token.split('.')
  if (parts.length !== 3) {
    throw new Error('Invalid JWT structure')
  }

  const [headerB64, payloadB64, signatureB64] = parts

  // Decode header
  let header: { alg?: string }
  try {
    header = JSON.parse(new TextDecoder().decode(base64UrlDecode(headerB64)))
  } catch {
    throw new Error('Invalid JWT header')
  }

  if (header.alg !== 'HS256') {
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

  // Verify signature - fail closed if secret is missing
  if (!secret) {
    throw new Error('Missing JWT secret in environment')
  }

  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret) as unknown as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify']
  )
  const data = encoder.encode(`${headerB64}.${payloadB64}`) as unknown as BufferSource
  const signature = base64UrlDecode(signatureB64) as unknown as BufferSource
  const valid = await crypto.subtle.verify('HMAC', key, signature, data)
  if (!valid) {
    throw new Error('Invalid signature')
  }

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

  const procEnv = (globalThis as any).process?.env
  const secret = c.env.SUPABASE_JWT_SECRET || (procEnv && procEnv.SUPABASE_JWT_SECRET)

  try {
    const user = await verifyAndDecodeJwt(token, secret)
    c.set('user', user)
    c.set('token', token)
    await next()
  } catch {
    return c.json({ detail: 'Invalid or missing authentication token' }, 401)
  }
}

/**
 * Helper to check user role directly in the database.
 */
export async function getDbUserRole(c: { env: AppContext['Bindings']; get: (key: 'token' | 'user') => any }): Promise<string | null> {
  const user = c.get('user') as User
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
