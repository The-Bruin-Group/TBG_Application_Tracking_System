import type { Bindings } from '../types'

interface AccessToken {
  token: string
  /** Epoch ms at which the token stops being usable. */
  expiresAt: number
}

/**
 * The in-flight (or most recent) token request.
 *
 * We cache the PROMISE, not the value. A queue batch starts its messages
 * together, so caching the resolved token would still let ten messages each
 * kick off their own mint before the first one returned; caching the promise
 * means they all await the same request.
 *
 * Module scope survives across invocations within an isolate, which is enough:
 * at max_concurrency 3 this mints on the order of three tokens an hour. It is
 * deliberately not KV — a token this cheap to re-mint is not worth a binding,
 * an extra round trip, and a second thing that can be stale.
 */
let inflight: Promise<AccessToken> | null = null

/** Test seam: isolates cannot be torn down between cases, module state can. */
export function resetDriveTokenCache(): void {
  inflight = null
}

/**
 * Whether the Worker holds the three Google OAuth secrets it needs to read Drive.
 *
 * Checked before anything is enqueued, not just when a token is minted. Without
 * them every message fails the same way, and the queue's retries, the DLQ and
 * the reconcile sweep each treat that as transient — one 250-row import burned
 * a day's free-plan queue operations in an hour that way. Missing config is
 * permanent until someone runs `wrangler secret put`, so the right number of
 * queue operations to spend on it is zero.
 */
export function driveConfigured(env: Bindings): boolean {
  return Boolean(
    (env.GOOGLE_CLIENT_ID || '').trim() &&
      (env.GOOGLE_CLIENT_SECRET || '').trim() &&
      (env.GOOGLE_REFRESH_TOKEN || '').trim(),
  )
}

/**
 * The token endpoint refused us, or we could not ask. Account-wide rather than
 * about any one document, which is why the consumer does not charge it to a row.
 */
export class DriveAuthError extends Error {}

async function mint(env: Bindings): Promise<AccessToken> {
  if (!driveConfigured(env)) {
    throw new DriveAuthError('Google OAuth is not configured (GOOGLE_CLIENT_ID/SECRET/REFRESH_TOKEN)')
  }
  const clientId = env.GOOGLE_CLIENT_ID!.trim()
  const clientSecret = env.GOOGLE_CLIENT_SECRET!.trim()
  const refreshToken = env.GOOGLE_REFRESH_TOKEN!.trim()

  // Not reaching Google at all is as account-wide as being refused: no document
  // can download until it clears, so it is a DriveAuthError too. Left as a plain
  // Error, the consumer would charge it to each row in turn.
  let res: Response
  try {
    res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    })
  } catch (err) {
    throw new DriveAuthError(`Google token endpoint unreachable: ${String(err)}`)
  }

  if (!res.ok) {
    // Worth reading closely when it fires: an invalid_grant here means the
    // refresh token is gone, which happens when the shared Drive account's
    // password is changed or its access is revoked — not something retrying
    // fixes. The Drive canary on the sync page exists to catch this early.
    throw new DriveAuthError(`Google token refresh failed (${res.status}): ${await res.text()}`)
  }

  const { access_token, expires_in } = (await res.json()) as {
    access_token: string
    expires_in: number
  }
  return { token: access_token, expiresAt: Date.now() + expires_in * 1000 }
}

/**
 * An access token for the shared Drive account that owns the Form's file
 * responses. Re-mints a minute before expiry so a token never dies mid-download.
 */
export async function driveAccessToken(env: Bindings): Promise<string> {
  const current = inflight ? await inflight.catch(() => null) : null
  if (current && current.expiresAt > Date.now() + 60_000) return current.token

  inflight = mint(env)
  return (await inflight).token
}

/**
 * Longest edge for a JPEG rendition, in pixels.
 *
 * Drive hands back `thumbnailLink` sized `=s220`, which is unusable at display
 * size, so the rewrite below is a correctness requirement rather than a tuning
 * knob. It is a maximum and never an upscale: a 450x450 original comes back
 * 450x450, so this is safe to apply blanket.
 */
const RENDITION_EDGE = 2000

/** Drive's own sizing suffix (`=s220`, `=w200-h150`) replaced with ours. */
function sizedRendition(link: string): string {
  return /=[-a-z0-9]+$/.test(link)
    ? link.replace(/=[-a-z0-9]+$/, `=s${RENDITION_EDGE}`)
    : `${link}=s${RENDITION_EDGE}`
}

/**
 * A JPEG rendition of a Drive file, or null when Drive has none yet.
 *
 * Browsers ship their own image decoders and never ask the operating system, so
 * only Safari — which delegates to ImageIO — can display a HEIC/HEIF upload.
 * Chrome and Firefox decline the format because it wraps HEVC, which is
 * patent-encumbered; that is a licensing position, not an oversight, so it will
 * not change. Storing the bytes therefore does not make them viewable.
 *
 * Drive already holds a JPEG preview of every image it has, generated for its
 * own web UI — which cannot rely on browser HEIC support either — with EXIF
 * rotation applied. So the rendition is both renderable and the right way up,
 * which a transcode of our own would have to get right by hand.
 *
 * The returned URL needs no Authorization header (one is accepted and ignored)
 * and is short-lived: fetch it immediately.
 *
 * Null deliberately folds two cases together — Drive has not generated the
 * rendition yet, likeliest for a file uploaded seconds ago, and a transient
 * failure reading the metadata. Neither is permanent, and the caller is patient
 * with both.
 */
export async function driveJpegRendition(env: Bindings, fileId: string): Promise<string | null> {
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}` +
      `?fields=thumbnailLink&supportsAllDrives=true`,
    { headers: { Authorization: `Bearer ${await driveAccessToken(env)}` } },
  )
  if (!res.ok) return null
  const { thumbnailLink } = (await res.json()) as { thumbnailLink?: string }
  return thumbnailLink ? sizedRendition(thumbnailLink) : null
}

/** Download URL for a Drive file's bytes. */
export function driveDownloadUrl(fileId: string): string {
  return (
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}` +
    `?alt=media&supportsAllDrives=true`
  )
}

/**
 * Extract Google Drive file ID from standard sharing URLs or document links.
 */
export function driveFileIdFromUrl(url?: string): string | null {
  if (!url) return null
  if (!/^https?:\/\/(drive|docs)\.google\.com\//i.test(url)) return null
  const match = url.match(/\/d\/([a-zA-Z0-9_-]+)/) || url.match(/[?&]id=([a-zA-Z0-9_-]+)/)
  return match?.[1] ?? null
}

