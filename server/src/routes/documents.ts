import { Hono } from 'hono'
import type { AppContext } from '../types'
import { SignedUrlsSchema, UploadUrlSchema } from '../types'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { requireAdmin } from '../authz/policies'
import { driveAccessToken } from '../lib/drive'
import { readBody } from '../lib/http'
import { createUploadUrl, signDocumentUrls } from '../data/documents'

const router = new Hono<AppContext>()

router.use('*', authMiddleware, actorMiddleware)

/** POST /api/documents/upload-url — a URL to upload one application document to. */
router.post('/upload-url', async (c) => {
  const [payload, err] = await readBody(c, UploadUrlSchema)
  if (err) return err
  return c.json(await createUploadUrl(c.env, c.get('actor'), payload))
})

/** POST /api/documents/signed-urls — read URLs for the paths the caller may open. */
router.post('/signed-urls', async (c) => {
  const [payload, err] = await readBody(c, SignedUrlsSchema)
  if (err) return err
  return c.json(await signDocumentUrls(c.env, c.get('actor'), payload.paths))
})

/**
 * GET /api/documents/drive-status — is the Google credential still alive?
 *
 * The document import depends on one refresh token for the shared Drive
 * account, and the two ways it dies are both silent and both routine: someone
 * changes that account's password, or revokes the app under its security
 * settings. Either one stops every import with no error anyone would see until a
 * reviewer opens an empty resume weeks later.
 *
 * `drive/v3/about` is enough to answer it. Because the files are owned by the
 * account we authenticate as — rather than shared into a service account — there
 * is no folder permission to check separately: if the token works, the files are
 * reachable.
 */
router.get('/drive-status', async (c) => {
  requireAdmin(c.get('actor'))
  if (!c.env.GOOGLE_REFRESH_TOKEN) {
    return c.json({ ok: false, error: 'Google account is not connected yet.' })
  }

  try {
    const res = await fetch(
      'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)',
      { headers: { Authorization: `Bearer ${await driveAccessToken(c.env)}` } },
    )

    if (!res.ok) {
      return c.json({ ok: false, error: `Google refused the request (${res.status}).` })
    }

    const about = (await res.json()) as { user?: { emailAddress?: string } }
    return c.json({ ok: true, account: about.user?.emailAddress ?? null })
  } catch (err) {
    // The token mint itself failed — almost always a revoked or expired refresh
    // token. Report it, do not leak the underlying message to the browser.
    console.error('drive-status probe failed:', err)
    return c.json({ ok: false, error: 'Could not authenticate with Google.' })
  }
})

export default router
