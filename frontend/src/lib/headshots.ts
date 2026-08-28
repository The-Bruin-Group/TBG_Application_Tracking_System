/**
 * Candidate headshot thumbnails.
 *
 * Synced headshots are stored as Google Drive URLs (see migration 008). Drive
 * exposes a native thumbnail endpoint that returns a resized image at a
 * requested width, so we can fill a small avatar without ever streaming the
 * full-resolution original — the browser fetches only a few kilobytes.
 */

/** Pull a Drive file id out of any of Drive's URL shapes. */
function driveFileId(url: string): string | null {
  const match =
    url.match(/\/d\/([a-zA-Z0-9_-]+)/) || url.match(/[?&]id=([a-zA-Z0-9_-]+)/)
  return match?.[1] ?? null
}

/**
 * Build a thumbnail URL sized to the avatar for a candidate headshot.
 *
 * - Google Drive → the `thumbnail` endpoint at `sizePx` wide (a small resized
 *   image, not the full photo).
 * - Any other http(s) image → returned unchanged (no resize available; the
 *   avatar still object-covers it, so only the display size renders).
 * - Storage paths, blanks, or unrecognized values → null, so the caller shows
 *   initials instead.
 */
export function headshotThumbUrl(
  raw: string | null | undefined,
  sizePx: number,
): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null

  if (trimmed.includes('drive.google.com') || trimmed.includes('docs.google.com')) {
    const id = driveFileId(trimmed)
    return id ? `https://drive.google.com/thumbnail?id=${id}&sz=w${sizePx}` : null
  }

  if (/^https?:\/\//i.test(trimmed)) return trimmed

  return null
}
