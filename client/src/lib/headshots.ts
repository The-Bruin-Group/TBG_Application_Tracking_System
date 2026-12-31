/**
 * Photos come in two sizes, both signed URLs from the Worker.
 *
 * `headshot_thumb_url` is a small square of a few KB, for the avatars in lists.
 * `headshot_url` is the photo itself, up to 5MB, for the screens that show one at
 * a time (the lightbox and the deliberation panel). A list must never use it:
 * a roster of full photos is most of a gigabyte per scroll, which is what took
 * Supabase down on 2026-10-03.
 */

/** A URL an avatar can load, or null so it shows initials (say, for a path that was never signed). */
export function avatarSrc(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() ?? ''
  return /^https?:\/\//i.test(trimmed) ? trimmed : null
}
