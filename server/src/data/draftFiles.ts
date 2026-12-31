import type { Bindings, DocumentKind } from '../types'
import { HttpError } from '../authz/errors'
import { UPLOAD_EXTENSIONS, storagePathBelongsTo } from '../authz/policies'
import { serviceClient } from './client'
import { thumbPath, withThumbs } from './thumbnails'

/**
 * Files uploaded before their application exists.
 *
 * They wait at `{user id}/draft-{kind}.{ext}`, and submitting copies them into
 * the application's own folder. No documents row ever names a draft, so
 * uploading another one cannot change an application already submitted.
 *
 * Applications from before this were recorded at `{user id}/{kind}.{ext}`,
 * where the applicant could still upload after the deadline. Those files stay
 * put, and no upload URL is made for that path any more.
 */
const DRAFT = 'draft-'

export const draftPath = (userId: string, kind: DocumentKind, ext: string) => `${userId}/${DRAFT}${kind}.${ext}`

const isDraft = (path: string) => path.split('/')[1]?.startsWith(DRAFT) ?? false

/** Whether `path` is `userId`'s own upload of `kind`: a draft, or one from before drafts had their own name. */
export function isOwnUpload(path: string, kind: DocumentKind, userId: string): boolean {
  return storagePathBelongsTo(path.replace(`/${DRAFT}`, '/'), kind, { id: userId, applicant_id: null })
}

/** Every path a user's own folder can hold. */
export const ownUploadPaths = (userId: string): string[] =>
  [
    ...new Set(
      withThumbs(
        (Object.keys(UPLOAD_EXTENSIONS) as DocumentKind[]).flatMap((kind) =>
          UPLOAD_EXTENSIONS[kind].flatMap((ext) => [draftPath(userId, kind, ext), `${userId}/${kind}.${ext}`]),
        ),
      ),
    ),
  ]

export interface FileCopy {
  kind: DocumentKind
  from: string
  to: string
  /** A copy that may fail without failing the submission. */
  optional?: boolean
}

/** One upload's copies: the file, and a headshot's thumbnail with it. */
export function copiesOf(kind: DocumentKind, from: string, to: string): FileCopy[] {
  const file = { kind, from, to }
  return kind === 'headshot' ? [file, { kind, from: thumbPath(from), to: thumbPath(to), optional: true }] : [file]
}

/** Copy uploads into a new application's folder. A missing one is a 422 the applicant can fix. */
export async function copyUploads(env: Bindings, copies: FileCopy[]): Promise<void> {
  const bucket = serviceClient(env).storage.from('documents')
  // allSettled, so no copy is still running when the caller cleans up after a failure.
  const results = await Promise.allSettled(
    copies.map(async ({ kind, from, to, optional }) => {
      const { error } = await bucket.copy(from, to)
      if (!error || optional) return
      const { status, statusCode } = error as { status?: number; statusCode?: string }
      if (status === 404 || statusCode === '404') {
        throw new HttpError(422, `Your ${kind.replace(/_/g, ' ')} did not finish uploading. Please upload it again.`)
      }
      throw new Error(`file copy failed: ${error.message}`)
    }),
  )
  const failed = results.find((r) => r.status === 'rejected')
  if (failed) throw failed.reason
}

/** Remove files nothing uses any more. Best effort: a leftover file is not worth failing the request for. */
export async function removeFiles(env: Bindings, paths: string[]): Promise<void> {
  if (paths.length === 0) return
  const { error } = await serviceClient(env).storage.from('documents').remove(paths)
  if (error) console.warn('could not remove unused files:', error.message, paths)
}

/** The drafts among these copies. Older uploads are left alone: an earlier application may still use them. */
export const draftsIn = (copies: FileCopy[]) => copies.map((c) => c.from).filter(isDraft)
