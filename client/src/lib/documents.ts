import { uploadToSignedUrl } from './supabase'
import { apiPost, uploadMessage } from './api'
import { imageFormatError, prepareHeadshot } from './imageUploads'
import { pdfProblem } from './pdfFile'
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
 * Validates and uploads an applicant document (resume, blind resume, or headshot).
 *
 * The Worker decides where it may go — the application's folder, or the
 * applicant's own folder before the application exists (`applicationId` null) —
 * and answers with a URL signed for that one object. The bytes then go straight
 * to Storage; the Worker never carries the file.
 */
export async function uploadApplicationDocument(
  applicationId: string | null,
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
    const problem = await pdfProblem(file)
    if (problem) throw new Error(problem)
  } else {
    // Shared with staff profile photos (lib/imageUploads.ts), and it names HEIC
    // specifically: an iPhone shoots it by default and nothing downstream can
    // render it, so the applicant needs the setting to change, not the list of
    // formats they missed.
    const badFormat = imageFormatError(file)
    if (badFormat) throw new Error(badFormat)
    if (file.size === 0) throw new Error('This file is empty. Choose another one.')

    if (file.size > MAX_IMAGE_SIZE) {
      throw new Error(`Image is too large (${(file.size / (1024 * 1024)).toFixed(1)}MB). Max image size is 5MB.`)
    }
  }

  // A headshot is stored smaller than it was taken, with a thumbnail for lists.
  const { photo: upload, thumb } = isPdf ? { photo: file, thumb: null } : await prepareHeadshot(file)
  const uploadExt = upload === file ? ext : 'jpg'
  const normalizedExt = isPdf ? 'pdf' : uploadExt === 'jpeg' ? 'jpg' : uploadExt
  const contentType = upload.type || (isPdf ? 'application/pdf' : 'image/jpeg')

  const target = await apiPost<{ path: string; token: string; thumb?: { path: string; token: string } }>('/api/documents/upload-url', {
    kind,
    ext: normalizedExt,
    ...(applicationId ? { application_id: applicationId } : {}),
  })
  const storagePath = target.path

  // The one storage call left in the browser, and it cannot choose its object:
  // the token is signed for exactly `storagePath`. A failed upload is an error —
  // this used to log and carry on, so the form recorded a file that was not there.
  const [{ error: uploadError }] = await Promise.all([
    uploadToSignedUrl('documents', storagePath, target.token, upload, { contentType, cacheControl: '3600' }),
    // Without its thumbnail a photo still counts: lists show initials instead.
    thumb && target.thumb
      ? uploadToSignedUrl('documents', target.thumb.path, target.thumb.token, thumb, {
          contentType: 'image/jpeg',
          cacheControl: '3600',
        }).catch(() => null)
      : null,
  ])
  if (uploadError) throw new Error(`Upload failed: ${uploadMessage(uploadError)}`)

  const signedUrl = await getSignedDocumentUrl(storagePath)

  return {
    storage_path: storagePath,
    filename: file.name,
    byte_size: upload.size,
    content_type: contentType,
    preview_url: signedUrl || URL.createObjectURL(upload),
  }
}

/** What identifies a file's contents, or '' where the browser can't work it out. */
export async function fileHash(file: File): Promise<string> {
  try {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
  } catch {
    return ''
  }
}

const SAFE_URL = /^(https:\/\/|blob:|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/|\/[^/])/i

/**
 * Signed URLs for a batch of document paths, from the Worker.
 *
 * - A value that is already a safe URL (https, blob, local dev, a public
 *   `/asset`) is returned as-is.
 * - Bucket paths are signed by the Worker for the ones the caller may open;
 *   the rest are simply absent from the map, and callers fall back as before.
 */
export async function getSignedDocumentUrls(
  paths: (string | null | undefined)[],
): Promise<Map<string, string>> {
  const urlMap = new Map<string, string>()
  const storagePaths: string[] = []

  for (const path of paths) {
    if (!path || path === '#' || path.trim() === '') continue
    const trimmed = path.trim()
    if (SAFE_URL.test(trimmed)) urlMap.set(trimmed, trimmed)
    else storagePaths.push(trimmed)
  }

  if (storagePaths.length === 0) return urlMap

  try {
    const signed = await apiPost<Record<string, string>>('/api/documents/signed-urls', {
      paths: [...new Set(storagePaths)],
    })
    for (const [path, url] of Object.entries(signed)) urlMap.set(path, url)
  } catch {
    // Unsigned paths fall back to resolveDocumentUrl's placeholder, as before.
  }

  return urlMap
}

/** A signed URL for one document path, or its safe fallback. */
export async function getSignedDocumentUrl(
  path?: string | null,
): Promise<string | null> {
  if (!path || path === '#' || path.trim() === '') return null
  const trimmed = path.trim()
  const signed = (await getSignedDocumentUrls([trimmed])).get(trimmed)
  return signed ?? resolveDocumentUrl(trimmed)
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
