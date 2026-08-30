import { supabase } from './supabase'

/**
 * Thin client for the FastAPI backend (server/).
 *
 * Auth still lives with Supabase: we read the current session's access token and
 * forward it as a Bearer header. The server verifies that JWT and authorizes the
 * request. Writes that have been migrated off the direct-to-Postgres path call
 * through here; everything else still uses supabase-js directly for now.
 */

const rawBase = import.meta.env.VITE_API_URL as string | undefined

if (!rawBase) {
  throw new Error('Missing VITE_API_URL. Copy it into client/.env.local (the server/ base URL).')
}

// No trailing slash, so `${API_BASE}${path}` with a leading-slash path is clean.
const API_BASE = rawBase.replace(/\/+$/, '')

async function authHeader(): Promise<Record<string, string>> {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  return token ? { Authorization: `Bearer ${token}` } : {}
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const resp = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(await authHeader()),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  if (!resp.ok) {
    // FastAPI puts the message under `detail`; fall back to text/status.
    let message = `${resp.status} ${resp.statusText}`
    try {
      const data = await resp.json()
      if (data?.detail) message = typeof data.detail === 'string' ? data.detail : message
    } catch {
      // non-JSON error body — keep the status line
    }
    throw new Error(message)
  }

  if (resp.status === 204) return undefined as T
  return (await resp.json()) as T
}

export function apiPost<T>(path: string, body?: unknown): Promise<T> {
  return request<T>('POST', path, body)
}

export function apiPatch<T>(path: string, body?: unknown): Promise<T> {
  return request<T>('PATCH', path, body)
}

export function apiPut<T>(path: string, body?: unknown): Promise<T> {
  return request<T>('PUT', path, body)
}

export function apiDelete<T>(path: string, body?: unknown): Promise<T> {
  return request<T>('DELETE', path, body)
}


export function apiGet<T>(path: string): Promise<T> {
  return request<T>('GET', path)
}
