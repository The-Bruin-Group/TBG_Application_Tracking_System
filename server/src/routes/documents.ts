import { Hono } from 'hono'
import type { AppContext } from '../types'
import { SignedUrlsSchema, UploadUrlSchema } from '../types'
import { authMiddleware } from '../middleware/auth'
import { costlyLimit } from '../middleware/rateLimit'
import { actorMiddleware } from '../authz/actor'
import { readBody } from '../lib/http'
import { createUploadUrl, signDocumentUrls } from '../data/documents'

const router = new Hono<AppContext>()

router.use('*', authMiddleware, actorMiddleware)

/** POST /api/documents/upload-url — a URL to upload one application document to. */
router.post('/upload-url', costlyLimit, async (c) => {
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

export default router
