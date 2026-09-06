/**
 * Candidate headshot thumbnails.
 *
 * Headshots live in the Supabase `documents` bucket and reach the client as
 * signed URLs, which cannot be resized — the avatar object-covers the full
 * image, so only the display size ever renders. Storage paths that were never
 * signed (a pending import, or a signing failure) return null so the caller
 * falls back to initials rather than requesting an object that is not there.
 */
export function headshotThumbUrl(
  raw: string | null | undefined,
  _sizePx: number,
): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null

  if (/^https?:\/\//i.test(trimmed)) return trimmed

  return null
}
