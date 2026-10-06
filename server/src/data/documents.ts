import type { Bindings, DocumentKind, Stage } from '../types'
import type { Actor } from '../authz/actor'
import { UPLOAD_EXTENSIONS, documentVisibleTo, isAdmin, storagePathBelongsTo } from '../authz/policies'
import { serviceClient } from './client'

/**
 * Files in the `documents` bucket. The browser never reads or writes the bucket
 * with its own session any more: the Worker decides, then hands back a URL
 * signed for exactly that one object, and the bytes still go straight between
 * the browser and Storage (the Worker never proxies a file).
 */

/** How long a signed read or upload URL works. Long enough to read a resume. */
const SIGNED_URL_SECONDS = 3600

const LOOKUP_CHUNK = 100

/**
 * Minted read URLs, remembered per isolate so the same object yields the same
 * URL string for a while.
 *
 * Signing mints a fresh token every call, so the URL changed on every request
 * and the browser — which caches by full URL — re-downloaded bytes it already
 * held. The pairwise screen is the worst of it: ApplicationCompare loads its
 * queue through useAsync, which has no cache, so every mount re-signed every
 * pair's resume, and merely toggling "show only mine" rotated the lot. Handing
 * back the same string lets the browser serve from its own disk cache instead,
 * and the Worker skips a subrequest.
 *
 * Deliberately NOT durable. An isolate is evicted when idle and is not shared
 * between colos, so this is best-effort: hot during a grading block or a
 * deliberation meeting, empty on a cold start, which is exactly the behaviour
 * it replaces. Never a correctness dependency.
 *
 * TTL is well under SIGNED_URL_SECONDS for two reasons. A URL must still be
 * comfortably valid when handed out — a token with a minute left fails in the
 * user's face — and a stable URL is how a re-upload (upsert, same path) can go
 * unnoticed, since the browser keeps the old bytes under it. Fifteen minutes
 * captures the churn that matters (mount, filter, revisit a pair) while keeping
 * that window short.
 *
 * Keyed by storage path, for the `documents` bucket only. Never by actor:
 * authorization happens in the callers, before this file is reached, and is
 * never cached — see signDocumentUrls versus signObjects below.
 */
const MEMO_TTL_MS = 15 * 60 * 1000
const MEMO_MAX_ENTRIES = 2000
const urlMemo = new Map<string, { url: string; expiresAt: number }>()

function memoizedUrl(path: string): string | undefined {
  const hit = urlMemo.get(path)
  if (!hit) return undefined
  if (hit.expiresAt <= Date.now()) {
    urlMemo.delete(path)
    return undefined
  }
  return hit.url
}

function rememberUrl(path: string, url: string): void {
  // A Map iterates in insertion order, so the leading keys are the oldest.
  // Drop what has expired before evicting anything still usable.
  if (urlMemo.size >= MEMO_MAX_ENTRIES) {
    const now = Date.now()
    for (const [key, entry] of urlMemo) if (entry.expiresAt <= now) urlMemo.delete(key)
    for (const key of urlMemo.keys()) {
      if (urlMemo.size < MEMO_MAX_ENTRIES) break
      urlMemo.delete(key)
    }
  }
  urlMemo.set(path, { url, expiresAt: Date.now() + MEMO_TTL_MS })
}

/** Test hook: start each case with an empty memo. */
export function clearSignedUrlMemo(): void {
  urlMemo.clear()
}

/**
 * A file in the caller's own upload folder — exactly `{user id}/{kind}.{ext}`,
 * held to the same shape as a recorded path, so `{user id}/../{someone}/…`
 * is not "their own folder".
 */
function isOwnUploadPath(path: string, actor: Actor): boolean {
  const kinds = Object.keys(UPLOAD_EXTENSIONS) as DocumentKind[]
  return kinds.some((kind) => storagePathBelongsTo(path, kind, { id: actor.id, applicant_id: null }))
}

/**
 * Signed read URLs for the paths the caller may open; the rest are left out,
 * the way RLS used to return nothing rather than an error.
 *
 *   - Admins: any object.
 *   - Anyone: their own upload folder, `{user id}/…` — what they uploaded before
 *     their application existed.
 *   - Otherwise the path must be named by a documents row that the caller may
 *     see under documentVisibleTo (judged by the application's own cycle) AND
 *     that sits in its own application's folders. The second check is what
 *     stops a row written before paths were validated, pointing at someone
 *     else's object, from lending out that object.
 */
export async function signDocumentUrls(
  env: Bindings,
  actor: Actor,
  paths: string[],
): Promise<Record<string, string>> {
  const wanted = [...new Set(paths.map((p) => p.trim()).filter(Boolean))]
  if (wanted.length === 0) return {}

  const allowed = new Set<string>()
  const rest: string[] = []
  for (const path of wanted) {
    if (isAdmin(actor) || isOwnUploadPath(path, actor)) allowed.add(path)
    else rest.push(path)
  }

  // 100 paths per lookup keeps the `in` filter's URL short.
  for (let i = 0; i < rest.length; i += LOOKUP_CHUNK) {
    const { data, error } = await serviceClient(env)
      .from('documents')
      .select('kind, storage_path, application:applications(id, applicant_id, cycle:cycles(current_stage, applications_close_at))')
      .in('storage_path', rest.slice(i, i + LOOKUP_CHUNK))
    if (error) throw new Error(`document lookup failed: ${error.message}`)

    for (const row of (data ?? []) as unknown as {
      kind: DocumentKind
      storage_path: string
      application: {
        id: string
        applicant_id: string | null
        cycle: { current_stage: Stage; applications_close_at: string | null }
      } | null
    }[]) {
      const app = row.application
      if (!app) continue
      if (!storagePathBelongsTo(row.storage_path, row.kind, app)) continue
      if (documentVisibleTo(actor, { kind: row.kind }, app, app.cycle)) allowed.add(row.storage_path)
    }
  }

  return signObjects(env, [...allowed])
}

/**
 * Signed read URLs for objects the CALLER HAS ALREADY AUTHORIZED. No checks of
 * its own — for data/ functions that loaded the documents rows, ran
 * documentVisibleTo and storagePathBelongsTo on them, and want the URLs
 * without a second lookup. Never call it with paths from a request.
 */
export async function signObjects(env: Bindings, paths: string[]): Promise<Record<string, string>> {
  if (paths.length === 0) return {}

  const urls: Record<string, string> = {}
  const unsigned: string[] = []
  for (const path of new Set(paths)) {
    const remembered = memoizedUrl(path)
    if (remembered) urls[path] = remembered
    else unsigned.push(path)
  }
  // Every path was still in hand: no request leaves the Worker at all.
  if (unsigned.length === 0) return urls

  const { data, error } = await serviceClient(env)
    .storage.from('documents')
    .createSignedUrls(unsigned, SIGNED_URL_SECONDS)
  if (error) throw new Error(`signed urls failed: ${error.message}`)

  for (const item of data ?? []) {
    if (item.path && item.signedUrl && !item.error) {
      urls[item.path] = item.signedUrl
      // A path that failed to sign is deliberately not remembered, so the next
      // read retries it rather than inheriting the failure.
      rememberUrl(item.path, item.signedUrl)
    }
  }
  return urls
}
