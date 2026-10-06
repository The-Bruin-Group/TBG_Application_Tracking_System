import { apiPost } from './api'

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
