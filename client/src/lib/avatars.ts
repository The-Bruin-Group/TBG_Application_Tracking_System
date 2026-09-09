import { supabase } from './supabase'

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

/** Object name for a user's photo. The extension is part of the path, so a
 *  format change leaves the old object behind — see removeOwnAvatar. */
function avatarPath(userId: string, ext: string): string {
  return `staff/${userId}.${ext === 'jpeg' ? 'jpg' : ext}`
}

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
 * Uploads the file and records the path on the caller's own user row.
 *
 * Both halves matter: the object write is governed by the storage policies, and
 * update_own_avatar re-checks that the path names the caller. If the RPC fails
 * the object is removed again, so a photo is never left orphaned in the bucket
 * with nothing pointing at it.
 */
export async function uploadOwnAvatar(
  userId: string,
  file: File,
): Promise<{ path: string | null; error: string | null }> {
  const invalid = validateAvatarFile(file)
  if (invalid) return { path: null, error: invalid }

  const ext = file.name.split('.').pop()?.toLowerCase() || 'jpg'
  const path = avatarPath(userId, ext)

  const { error: uploadError } = await supabase.storage.from(BUCKET).upload(path, file, {
    cacheControl: '3600',
    upsert: true,
    contentType: file.type || 'image/jpeg',
  })
  if (uploadError) return { path: null, error: uploadError.message }

  const { error: rpcError } = await supabase.rpc('update_own_avatar', { p_path: path })
  if (rpcError) {
    await supabase.storage.from(BUCKET).remove([path])
    return { path: null, error: rpcError.message }
  }

  // A previous photo in a different format is a different object name, so it
  // would linger in the bucket unreferenced. Clear the stale extensions.
  const stale = ALLOWED_EXTS.filter((e) => e !== 'jpeg')
    .map((e) => avatarPath(userId, e))
    .filter((p) => p !== path)
  if (stale.length) await supabase.storage.from(BUCKET).remove(stale)

  return { path, error: null }
}

/** Clears the photo: unsets the column first, then deletes the bytes. */
export async function removeOwnAvatar(
  userId: string,
): Promise<{ error: string | null }> {
  const { error: rpcError } = await supabase.rpc('update_own_avatar', { p_path: null })
  if (rpcError) return { error: rpcError.message }

  const paths = ALLOWED_EXTS.filter((e) => e !== 'jpeg').map((e) => avatarPath(userId, e))
  await supabase.storage.from(BUCKET).remove(paths)
  return { error: null }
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

  try {
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(trimmed, 3600)
    if (!error && data?.signedUrl) return data.signedUrl
  } catch {
    // Storage unreachable — initials are a fine fallback.
  }
  return null
}

/** Batch variant for rosters, so a 40-person list is one request not forty. */
export async function getSignedAvatarUrls(
  paths: (string | null | undefined)[],
): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  const clean = [...new Set(paths.filter((p): p is string => !!p && p.trim() !== ''))]
  if (clean.length === 0) return map

  try {
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrls(clean, 3600)
    if (!error && data) {
      for (const item of data) {
        if (item.path && item.signedUrl && !item.error) map.set(item.path, item.signedUrl)
      }
    }
  } catch {
    // Same fallback as above.
  }
  return map
}
