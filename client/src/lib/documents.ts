import { supabase } from './supabase'
import type { DocumentKind } from '../types'

export interface UploadedDocumentResult {
  storage_path: string
  filename: string
  byte_size: number
  content_type: string
  preview_url: string
}

const MAX_PDF_SIZE = 10 * 1024 * 1024 // 10MB
const MAX_IMAGE_SIZE = 5 * 1024 * 1024 // 5MB

/**
 * Validates and uploads an applicant document (resume, blind resume, or headshot)
 * directly to the Supabase Storage `documents` bucket under `{applicationId}/{kind}.{ext}`.
 */
export async function uploadApplicationDocument(
  applicationId: string,
  kind: DocumentKind,
  file: File,
): Promise<UploadedDocumentResult> {
  const isPdf = kind === 'resume' || kind === 'name_blocked_resume'
  const ext = file.name.split('.').pop()?.toLowerCase() || (isPdf ? 'pdf' : 'jpg')

  if (isPdf) {
    if (file.type && file.type !== 'application/pdf' && ext !== 'pdf') {
      throw new Error('Only PDF files are accepted for resumes.')
    }
    if (file.size > MAX_PDF_SIZE) {
      throw new Error(`File is too large (${(file.size / (1024 * 1024)).toFixed(1)}MB). Max PDF size is 10MB.`)
    }
  } else {
    const validImageTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp']
    if (file.type && !validImageTypes.includes(file.type) && !['jpg', 'jpeg', 'png', 'webp'].includes(ext)) {
      throw new Error('Only JPG, PNG, or WEBP images are accepted for headshots.')
    }
    if (file.size > MAX_IMAGE_SIZE) {
      throw new Error(`Image is too large (${(file.size / (1024 * 1024)).toFixed(1)}MB). Max image size is 5MB.`)
    }
  }

  const normalizedExt = isPdf ? 'pdf' : ext === 'jpeg' ? 'jpg' : ext
  const storagePath = `${applicationId}/${kind}.${normalizedExt}`
  const contentType = file.type || (isPdf ? 'application/pdf' : 'image/jpeg')

  try {
    const { error: uploadError } = await supabase.storage
      .from('documents')
      .upload(storagePath, file, {
        cacheControl: '3600',
        upsert: true,
        contentType,
      })

    if (uploadError) {
      console.warn('Supabase storage upload error:', uploadError.message)
    }
  } catch (err) {
    console.warn('Storage service upload attempt failed:', err)
  }

  const signedUrl = await getSignedDocumentUrl(storagePath)

  return {
    storage_path: storagePath,
    filename: file.name,
    byte_size: file.size,
    content_type: contentType,
    preview_url: signedUrl || URL.createObjectURL(file),
  }
}

/**
 * Permanently removes document blobs from the Supabase Storage `documents`
 * bucket. Server-side RPCs (e.g. delete_cycle) delete the DB rows and hand back
 * the storage paths; the bytes must be removed here through the Storage API,
 * because Supabase rejects direct SQL deletes on the storage tables. Blank paths
 * are ignored. Returns an error message if the removal failed, else null.
 */
export async function removeDocuments(
  paths: (string | null | undefined)[],
): Promise<{ error: string | null }> {
  const clean = paths.filter((p): p is string => !!p && p.trim() !== '')
  if (clean.length === 0) return { error: null }

  const { error } = await supabase.storage.from('documents').remove(clean)
  return { error: error?.message ?? null }
}

/**
 * Resolves a batch of document storage paths into signed URLs from Supabase Storage.
 *
 * - If a path is already an external URL (http://, https://, blob:, data:), it is returned as-is.
 * - If a path is in Supabase Storage (`documents` bucket), creates signed URLs with 1 hour expiry.
 * - If signed URL creation fails or path is not found in storage, the original path is returned
 *   so resolveDocumentUrl can handle local fallbacks.
 */
export async function getSignedDocumentUrls(
  paths: (string | null | undefined)[],
): Promise<Map<string, string>> {
  const urlMap = new Map<string, string>()
  const storagePaths: string[] = []

  for (const path of paths) {
    if (!path || path === '#' || path.trim() === '') continue
    const trimmed = path.trim()

    // Safe URL schemes or local public paths (explicitly exclude data: and javascript:)
    if (/^(https:\/\/|blob:|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/|\/[^/])/i.test(trimmed)) {
      urlMap.set(trimmed, trimmed)
    } else {
      storagePaths.push(trimmed)
    }
  }

  if (storagePaths.length === 0) {
    return urlMap
  }

  try {
    const { data, error } = await supabase.storage
      .from('documents')
      .createSignedUrls(storagePaths, 3600)

    if (!error && data) {
      for (const item of data) {
        if (item.path && item.signedUrl && !item.error) {
          urlMap.set(item.path, item.signedUrl)
        }
      }
    }
  } catch {
    // Graceful fallback if storage service is offline or unconfigured
  }

  return urlMap
}

/**
 * Filename a downloader should receive for a document.
 *
 * Composed at request time from the application record rather than stored on the
 * row, so the privilege check that governs the name is the same one that governs
 * the data: a caller who cannot read the applicant's name cannot produce a
 * filename containing it.
 *
 * `name_blocked_resume` never gets a personalised name. It is the one document a
 * name-blind reviewer is allowed to fetch, so a filename is exactly the kind of
 * side channel that would undo what migrations 013/014 enforce in the database.
 */
export function documentDownloadName(
  kind: DocumentKind,
  applicant?: { first_name?: string | null; last_name?: string | null } | null,
): string {
  if (kind === 'name_blocked_resume') return 'redacted-resume.pdf'

  const isHeadshot = kind === 'headshot'
  const ext = isHeadshot ? 'jpg' : 'pdf'
  const label = isHeadshot ? 'Headshot' : 'Resume'

  const parts = [applicant?.last_name, applicant?.first_name]
    .map((v) => (v ?? '').trim())
    .filter(Boolean)

  if (parts.length === 0) return `${label.toLowerCase()}.${ext}`
  return `${parts.join('_')}_${label}.${ext}`.replace(/\s+/g, '-')
}

/**
 * Resolves a single document storage path into a signed URL from Supabase Storage.
 *
 * `downloadAs` sets the filename the browser saves it under, via Storage's own
 * Content-Disposition — see documentDownloadName for why that is composed here
 * rather than read off the row.
 */
export async function getSignedDocumentUrl(
  path?: string | null,
  downloadAs?: string,
): Promise<string | null> {
  if (!path || path === '#' || path.trim() === '') return null
  const trimmed = path.trim()

  if (/^(https:\/\/|blob:|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/|\/[^/])/i.test(trimmed)) {
    return trimmed
  }

  try {
    const { data, error } = await supabase.storage
      .from('documents')
      .createSignedUrl(trimmed, 3600, downloadAs ? { download: downloadAs } : undefined)

    if (!error && data?.signedUrl) {
      return data.signedUrl
    }
  } catch {
    // Fallback below
  }

  return resolveDocumentUrl(trimmed)
}

/**
 * Document URL resolution utility.
 *
 * Resolves a raw document storage path or URL into a viewable preview URL.
 * - Enforces strict protocol validation: only HTTPS, local blob, and local dev HTTP.
 * - Explicitly neutralizes javascript: and data: schemes.
 * - Relative / seed paths that are not served directly map to `/resume-placeholder.pdf`.
 *
 * Document bytes now live in the Supabase `documents` bucket, so there is no
 * Google Drive branch: a Drive link was never a path this app could sign, gate,
 * or render with pdf.js. Documents reach here as signed bucket URLs.
 */
export function resolveDocumentUrl(path?: string | null): string | null {
  if (!path || path === '#' || path.trim() === '') {
    return null
  }

  const trimmed = path.trim()

  // Absolute local public asset path (e.g. /resume-placeholder.pdf)
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed
  }

  try {
    const parsed = new URL(trimmed)
    const isLocalDev =
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') &&
      parsed.protocol === 'http:'
    const isBlob = parsed.protocol === 'blob:'
    const isHttps = parsed.protocol === 'https:'

    // Reject non-secure schemes (including data: and javascript:)
    if (!isHttps && !isBlob && !isLocalDev) {
      return '/resume-placeholder.pdf'
    }

    return trimmed
  } catch {
    return '/resume-placeholder.pdf'
  }
}
