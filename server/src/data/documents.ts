import type { Bindings, DocumentKind, Stage, UploadUrlPayload } from '../types'
import type { Actor } from '../authz/actor'
import { HttpError, conflict, forbidden, notFound } from '../authz/errors'
import {
  UPLOAD_EXTENSIONS,
  canEditApplication,
  documentVisibleTo,
  isAdmin,
  isStaff,
  ownsApplication,
  storagePathBelongsTo,
} from '../authz/policies'
import { WITHDRAWN } from './applications'
import { serviceClient } from './client'
import { draftPath, isOwnUpload, removeFiles } from './draftFiles'
import { chunks } from './shape'
import { thumbPath } from './thumbnails'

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
 * that window short. See forgetSignedUrl for the other half.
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

/**
 * Forgets one path, so the next read signs it again.
 *
 * Called where an object is about to be overwritten. Best-effort by nature —
 * the upload may be minted by one isolate and the stale entry held by another —
 * so it shortens the window rather than closing it. The TTL above is the actual
 * bound.
 */
function forgetSignedUrl(path: string): void {
  urlMemo.delete(path)
}

/** Test hook: start each case with an empty memo. */
export function clearSignedUrlMemo(): void {
  urlMemo.clear()
}

/**
 * A URL the browser can upload one file to (the successor to the bucket's
 * insert policy, documents_bucket_insert).
 *
 *   - First submission (no application yet): a draft in the caller's own
 *     folder, any time and by any signed-in account. Submitting copies it out
 *     (data/draftFiles.ts), so this never reaches a submitted application.
 *   - An existing application: its folder, `{application id}/{kind}.{ext}`, for
 *     whoever may edit it — the applicant until the deadline, an admin any time.
 *
 * The file name is chosen here, never by the browser, so a request can only
 * ever name one of those paths. The bucket's own size and MIME limits still
 * apply to the upload itself.
 *
 * A headshot also gets a URL for its thumbnail, which the browser makes. The old
 * thumbnail is removed first: if the new one never arrives, lists must show
 * initials rather than the previous photo.
 */
export async function createUploadUrl(env: Bindings, actor: Actor, input: UploadUrlPayload) {
  if (!UPLOAD_EXTENSIONS[input.kind].includes(input.ext)) {
    throw new HttpError(422, `A ${input.kind.replace(/_/g, ' ')} must be ${UPLOAD_EXTENSIONS[input.kind].join(', ')}.`)
  }

  let path = draftPath(actor.id, input.kind, input.ext)
  if (input.application_id) {
    const { data, error } = await serviceClient(env)
      .from('applications')
      .select('id, applicant_id, status, cycle:cycles(current_stage, applications_close_at)')
      .eq('id', input.application_id)
      .maybeSingle()
    if (error) throw new Error(`application lookup failed: ${error.message}`)
    const app = data as unknown as {
      id: string
      applicant_id: string | null
      status: string
      cycle: { current_stage: Stage; applications_close_at: string | null }
    } | null
    if (!app || !(ownsApplication(actor, app) || isStaff(actor))) throw notFound('application not found')
    if (!canEditApplication(actor, app, app.cycle)) {
      throw forbidden(ownsApplication(actor, app) ? 'applications are closed for this cycle.' : 'admin only')
    }
    if (app.status === 'withdrawn' && !isAdmin(actor)) throw conflict(WITHDRAWN)
    path = `${app.id}/${input.kind}.${input.ext}`
  }

  const target = await signUpload(env, path)
  if (input.kind !== 'headshot') return target
  await removeFiles(env, [thumbPath(path)])
  const { path: thumb, token } = await signUpload(env, thumbPath(path))
  return { ...target, thumb: { path: thumb, token } }
}

async function signUpload(env: Bindings, path: string) {
  // This upload upserts, so whatever is at `path` is about to be replaced and
  // any URL we are still handing out for it points at the old bytes.
  forgetSignedUrl(path)
  const { data, error } = await serviceClient(env)
    .storage.from('documents')
    .createSignedUploadUrl(path, { upsert: true })
  if (error || !data) throw new Error(`signed upload url failed: ${error?.message ?? 'no data'}`)
  return { path, token: data.token, signed_url: data.signedUrl }
}

/**
 * A file in the caller's own upload folder, held to the same shape as a
 * recorded path, so `{user id}/../{someone}/…` is not "their own folder".
 */
function isOwnUploadPath(path: string, actor: Actor): boolean {
  const kinds = Object.keys(UPLOAD_EXTENSIONS) as DocumentKind[]
  return kinds.some((kind) => isOwnUpload(path, kind, actor.id))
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
  for (const batch of chunks(rest, LOOKUP_CHUNK)) {
    const { data, error } = await serviceClient(env)
      .from('documents')
      .select('kind, storage_path, application:applications(id, applicant_id, cycle:cycles(current_stage, applications_close_at))')
      .in('storage_path', batch)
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
