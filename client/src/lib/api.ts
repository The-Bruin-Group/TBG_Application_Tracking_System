import { isAuthRetryableFetchError, supabase, viteEnv } from './supabase'

/**
 * Thin client for the Cloudflare Worker backend (server/).
 *
 * Auth still lives with Supabase: we read the current session's access token and
 * forward it as a Bearer header. The server verifies that JWT and authorizes the
 * request. Every read and write goes through here.
 */

const rawBase = viteEnv?.VITE_API_URL ?? ''

// No trailing slash, so `${API_BASE}${path}` with a leading-slash path is clean.
const API_BASE = rawBase.replace(/\/+$/, '')

/**
 * A failed Worker call, carrying the HTTP status so a screen can tell "not
 * allowed" (403) from "wrong phase" (409) from "server broke" (500), and so the
 * query client can skip retrying a 4xx. It is still an Error, so every catch
 * that only reads `err.message` keeps working.
 */
export class ApiError extends Error {
  readonly status: number
  readonly code?: string

  constructor(status: number, message: string, code?: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

/** What to say when no answer came back. Browsers word it their own way: "Failed to fetch", "Load failed". */
export const UNREACHABLE = "Couldn't reach the server. Check your connection and try again."

/** The message in a failed file upload, unless it failed for want of an answer. */
export const uploadMessage = (error: Error & { status?: number }): string => (error.status ? error.message : UNREACHABLE)

/** Refused because the page was out of date: saving would have undone newer work. */
export function isStale(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'stale'
}

/** Whether retrying could help: network failures and 5xx, never a 4xx. */
export function isRetryable(err: unknown): boolean {
  return !(err instanceof ApiError && err.status < 500)
}

const refusedListeners = new Set<() => void>()

/** Runs `listener` when the server refuses a request (403). Returns how to stop. */
export function onRefused(listener: () => void): () => void {
  refusedListeners.add(listener)
  return () => void refusedListeners.delete(listener)
}

export interface RequestOptions {
  /**
   * Use this access token instead of asking supabase-js for the session.
   * Required inside an onAuthStateChange callback: getSession() waits on the
   * same auth lock that callback runs under, and would deadlock.
   */
  token?: string
}

async function authHeader(options?: RequestOptions): Promise<Record<string, string>> {
  let token = options?.token
  if (token === undefined) {
    const { data, error } = await supabase.auth.getSession()
    // The token expired and couldn't be renewed. Asking without one would come
    // back as a 401, which reads as "not allowed" and is never retried.
    if (!data.session && isAuthRetryableFetchError(error)) throw new Error(UNREACHABLE, { cause: error })
    token = data.session?.access_token
  }
  return token ? { Authorization: `Bearer ${token}` } : {}
}

/**
 * The server's `{ detail }` as one readable line. A validation failure's detail
 * is Zod's list of issues; joined, it says which field was wrong instead of
 * falling back to "422 Unprocessable Entity".
 */
function detailMessage(detail: unknown): string | null {
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail) && detail.length > 0) {
    return detail
      .map((issue: { path?: (string | number)[]; message?: string }) => {
        const field = issue.path?.length ? `${issue.path.join('.')}: ` : ''
        return `${field}${issue.message ?? 'invalid'}`
      })
      .join('; ')
  }
  return null
}

async function request<T>(method: string, path: string, body?: unknown, options?: RequestOptions): Promise<T> {
  const headers = { 'Content-Type': 'application/json', ...(await authHeader(options)) }
  // fetch rejects only when no answer came back; a refusal is an answer.
  const resp = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch((cause: unknown) => {
    throw new Error(UNREACHABLE, { cause })
  })

  if (!resp.ok) {
    // The server puts the message under `detail`; fall back to the status line.
    let message = `${resp.status} ${resp.statusText}`
    let code: string | undefined
    try {
      const body = await resp.json()
      message = detailMessage(body?.detail) ?? message
      code = body?.code
    } catch {
      // non-JSON error body — keep the status line
    }
    // Not for a handed-in token: that is the session reading its own profile.
    if (resp.status === 403 && !options?.token) refusedListeners.forEach((tell) => tell())
    throw new ApiError(resp.status, message, code)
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


export function apiGet<T>(path: string, options?: RequestOptions): Promise<T> {
  return request<T>('GET', path, undefined, options)
}
