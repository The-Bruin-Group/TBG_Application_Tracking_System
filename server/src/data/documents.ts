import type { Bindings, DocumentKind, Stage, UploadUrlPayload } from '../types'
import type { Actor } from '../authz/actor'
import { HttpError, forbidden, notFound } from '../authz/errors'
import {
  UPLOAD_EXTENSIONS,
  canEditApplication,
  documentVisibleTo,
  isAdmin,
  isStaff,
  ownsApplication,
  storagePathBelongsTo,
} from '../authz/policies'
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
 * A URL the browser can upload one file to (the successor to the bucket's
 * insert policy, documents_bucket_insert).
 *
 *   - First submission (no application yet): the caller's own folder,
 *     `{user id}/{kind}.{ext}` — any signed-in account, as before.
 *   - An existing application: its folder, `{application id}/{kind}.{ext}`, for
 *     whoever may edit it — the applicant until the deadline, an admin any time.
 *
 * The file name is chosen here, never by the browser, so a request can only
 * ever name one of those paths. The bucket's own size and MIME limits still
 * apply to the upload itself.
 */
export async function createUploadUrl(env: Bindings, actor: Actor, input: UploadUrlPayload) {
  if (!UPLOAD_EXTENSIONS[input.kind].includes(input.ext)) {
    throw new HttpError(422, `A ${input.kind.replace(/_/g, ' ')} must be ${UPLOAD_EXTENSIONS[input.kind].join(', ')}.`)
  }

  let folder = actor.id
  if (input.application_id) {
    const { data, error } = await serviceClient(env)
      .from('applications')
      .select('id, applicant_id, cycle:cycles(current_stage, applications_close_at)')
      .eq('id', input.application_id)
      .maybeSingle()
    if (error) throw new Error(`application lookup failed: ${error.message}`)
    const app = data as unknown as {
      id: string
      applicant_id: string | null
      cycle: { current_stage: Stage; applications_close_at: string | null }
    } | null
    if (!app || !(ownsApplication(actor, app) || isStaff(actor))) throw notFound('application not found')
    if (!canEditApplication(actor, app, app.cycle)) {
      throw forbidden(ownsApplication(actor, app) ? 'applications are closed for this cycle.' : 'admin only')
    }
    folder = app.id
  }

  const path = `${folder}/${input.kind}.${input.ext}`
  const { data, error } = await serviceClient(env)
    .storage.from('documents')
    .createSignedUploadUrl(path, { upsert: true })
  if (error || !data) throw new Error(`signed upload url failed: ${error?.message ?? 'no data'}`)
  return { path, token: data.token, signed_url: data.signedUrl }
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
  const { data, error } = await serviceClient(env)
    .storage.from('documents')
    .createSignedUrls(paths, SIGNED_URL_SECONDS)
  if (error) throw new Error(`signed urls failed: ${error.message}`)

  const urls: Record<string, string> = {}
  for (const item of data ?? []) {
    if (item.path && item.signedUrl && !item.error) urls[item.path] = item.signedUrl
  }
  return urls
}
