import type { Bindings } from '../types'
import type { Actor } from '../authz/actor'
import { HttpError } from '../authz/errors'
import { requireStaff } from '../authz/policies'
import { serviceClient } from './client'

/**
 * Staff profile photos, in the private `avatars` bucket — the successor to its
 * storage policies and to update_own_avatar (which read auth.uid()).
 *
 * Staff read any colleague's photo; each staff member writes only their own,
 * at exactly `staff/{own id}.{ext}`. The Worker builds that path itself, so a
 * request can only ever name the caller's own photo.
 */

const BUCKET = 'avatars'
const EXTENSIONS = ['png', 'jpg', 'webp'] as const
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
const AVATAR_PATH = new RegExp(`^staff/${UUID}\\.(png|jpg|webp)$`)

/** jpeg is stored as jpg, so one photo has one name per format. */
function extension(raw: string): (typeof EXTENSIONS)[number] {
  const ext = raw.trim().toLowerCase() === 'jpeg' ? 'jpg' : raw.trim().toLowerCase()
  if (!(EXTENSIONS as readonly string[]).includes(ext)) throw new HttpError(422, 'Choose a JPG, PNG, or WEBP image.')
  return ext as (typeof EXTENSIONS)[number]
}

const pathFor = (actor: Actor, ext: string) => `staff/${actor.id}.${ext}`

/** A URL to upload the caller's own photo to (staff). */
export async function avatarUploadUrl(env: Bindings, actor: Actor, rawExt: string) {
  requireStaff(actor)
  const path = pathFor(actor, extension(rawExt))
  const { data, error } = await serviceClient(env).storage.from(BUCKET).createSignedUploadUrl(path, { upsert: true })
  if (error || !data) throw new Error(`avatar upload url failed: ${error?.message ?? 'no data'}`)
  return { path, token: data.token }
}

/**
 * Point the caller's profile at the photo they just uploaded (staff), and
 * remove their photo in any other format, which would otherwise linger in the
 * bucket with nothing referring to it.
 */
export async function setOwnAvatar(env: Bindings, actor: Actor, rawExt: string) {
  requireStaff(actor)
  const ext = extension(rawExt)
  const path = pathFor(actor, ext)
  const db = serviceClient(env)
  const { error } = await db.from('users').update({ avatar_path: path }).eq('id', actor.id)
  if (error) throw new Error(`avatar update failed: ${error.message}`)

  const stale = EXTENSIONS.filter((e) => e !== ext).map((e) => pathFor(actor, e))
  const { error: rmError } = await db.storage.from(BUCKET).remove(stale)
  if (rmError) console.error('avatar: could not remove old formats', actor.id, rmError.message)
  return { path }
}

/** Clear the caller's photo (staff): unset the column first, then remove the files. */
export async function removeOwnAvatar(env: Bindings, actor: Actor) {
  requireStaff(actor)
  const db = serviceClient(env)
  const { error } = await db.from('users').update({ avatar_path: null }).eq('id', actor.id)
  if (error) throw new Error(`avatar update failed: ${error.message}`)
  const { error: rmError } = await db.storage.from(BUCKET).remove(EXTENSIONS.map((e) => pathFor(actor, e)))
  if (rmError) console.error('avatar: could not remove files', actor.id, rmError.message)
}

/**
 * Signed URLs for colleagues' photos (staff — avatars_bucket_read). Only paths
 * of the one shape a photo can have are signed; anything else is left out.
 */
export async function signAvatarUrls(env: Bindings, actor: Actor, paths: string[]): Promise<Record<string, string>> {
  requireStaff(actor)
  const wanted = [...new Set(paths.map((p) => p.trim()))].filter((p) => AVATAR_PATH.test(p))
  if (wanted.length === 0) return {}
  const { data, error } = await serviceClient(env).storage.from(BUCKET).createSignedUrls(wanted, 3600)
  if (error) throw new Error(`avatar urls failed: ${error.message}`)
  const urls: Record<string, string> = {}
  for (const item of data ?? []) {
    if (item.path && item.signedUrl && !item.error) urls[item.path] = item.signedUrl
  }
  return urls
}
