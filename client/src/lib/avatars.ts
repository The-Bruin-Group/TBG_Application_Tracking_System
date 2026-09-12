import { supabase } from './supabase'
import { apiDelete, apiPost, apiPut } from './api'

/**
 * Staff profile photos.
 *
 * Separate bucket from `documents` on purpose: that bucket's policies are the
 * storage half of applicant name-blinding, and staff headshots have nothing to
 * do with it. The path convention `staff/{user_id}.{ext}` is enforced again by
 * the storage policies and by update_own_avatar(), so a bad path here fails
 * loudly rather than writing somewhere unexpected.
 */

const BUCKET = 'avatars'
const MAX_AVATAR_SIZE = 5 * 1024 * 1024 // 5MB — matches the bucket's own limit
const ALLOWED_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp']
const ALLOWED_EXTS = ['jpg', 'jpeg', 'png', 'webp']

export function validateAvatarFile(file: File): string | null {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? ''

  // Accept on either signal, but never on the ABSENCE of both: some browsers
  // report an empty type for a drag-and-dropped file, and guarding the whole
  // check behind `file.type &&` would wave those through on any extension.
  const typeAllowed = file.type ? ALLOWED_TYPES.includes(file.type) : false
  const extAllowed = ALLOWED_EXTS.includes(ext)
  if (!typeAllowed && !extAllowed) {
    return 'Choose a JPG, PNG, or WEBP image.'
  }
  if (file.size > MAX_AVATAR_SIZE) {
    return `That image is ${(file.size / (1024 * 1024)).toFixed(1)}MB. The limit is 5MB.`
  }
  return null
}

/**
 * Uploads the caller's photo and points their profile at it.
 *
 * The Worker picks the object (`staff/{your id}.{ext}`) and signs an upload URL
 * for exactly that one; the bytes go straight to Storage. Then the Worker
 * records the path and removes the photo in any other format.
 */
export async function uploadOwnAvatar(
  _userId: string,
  file: File,
): Promise<{ path: string | null; error: string | null }> {
  const invalid = validateAvatarFile(file)
  if (invalid) return { path: null, error: invalid }

  const ext = file.name.split('.').pop()?.toLowerCase() || 'jpg'
  try {
    const target = await apiPost<{ path: string; token: string }>('/api/me/avatar/upload-url', { ext })
    const { error: uploadError } = await supabase.storage
      .from(BUCKET)
      .uploadToSignedUrl(target.path, target.token, file, {
        cacheControl: '3600',
        contentType: file.type || 'image/jpeg',
      })
    if (uploadError) return { path: null, error: uploadError.message }

    const { path } = await apiPut<{ path: string }>('/api/me/avatar', { ext })
    return { path, error: null }
  } catch (err) {
    return { path: null, error: err instanceof Error ? err.message : 'Could not save your photo.' }
  }
}

/** Clears the photo: the Worker unsets the column first, then deletes the files. */
export async function removeOwnAvatar(_userId: string): Promise<{ error: string | null }> {
  try {
    await apiDelete('/api/me/avatar')
    return { error: null }
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Could not remove your photo.' }
  }
}

/**
 * Signs a stored avatar path for display. The bucket is private, so an unsigned
 * path renders nothing — callers fall back to initials, which Avatar already
 * does when given null.
 */
export async function getSignedAvatarUrl(path?: string | null): Promise<string | null> {
  const trimmed = path?.trim()
  if (!trimmed) return null
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  return (await getSignedAvatarUrls([trimmed])).get(trimmed) ?? null
}

/** Batch variant for rosters, so a 40-person list is one request not forty. */
export async function getSignedAvatarUrls(
  paths: (string | null | undefined)[],
): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  const clean = [...new Set(paths.filter((p): p is string => !!p && p.trim() !== ''))]
  if (clean.length === 0) return map

  try {
    const signed = await apiPost<Record<string, string>>('/api/team/avatars/signed-urls', { paths: clean })
    for (const [path, url] of Object.entries(signed)) map.set(path, url)
  } catch {
    // Worker or Storage unreachable — initials are a fine fallback.
  }
  return map
}
