import { Hono } from 'hono'
import type { AppContext, DocSyncMessage } from '../types'
import { CycleOptionalQuerySchema, CycleQuerySchema } from '../types'
import { readBody, readQuery } from '../lib/http'
import { rotateWebhookSecret, webhookConfig } from '../data/cycles'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { requireAdmin } from '../authz/policies'
import { driveAccessToken } from '../lib/drive'
import { createFormReader, readApplicant, readDocuments, type FormPayload } from '../lib/formSubmission'
import {
  cycleQuestions,
  driveDocumentRow,
  findActiveCycle,
  upsertFormApplication,
  upsertFormDocuments,
  upsertFormResponses,
} from '../data/intake'

const webhooksRouter = new Hono<AppContext>()

webhooksRouter.post('/google-form', async (c) => {
  const secret = c.req.header('x-webhook-secret') || new URL(c.req.url).searchParams.get('secret')
  if (!secret) {
    return c.json({ ok: false, error: 'Missing webhook secret' }, 401)
  }

  // The form feeds the live cycle, and only with that cycle's secret.
  const cycle = await findActiveCycle(c.env)
  if (!cycle) {
    return c.json({ ok: false, error: 'No active cycle found' }, 404)
  }

  if (cycle.webhook_secret !== secret) {
    return c.json({ ok: false, error: 'Invalid webhook secret' }, 403)
  }

  let payload: FormPayload
  try {
    payload = await c.req.json()
  } catch {
    return c.json({ ok: false, error: 'Invalid JSON payload' }, 400)
  }

  const form = createFormReader(payload)
  const parsed = readApplicant(form, cycle)
  if (!parsed.ok) return c.json({ ok: false, error: parsed.error }, 400)
  const { applicant } = parsed

  // Upsert application. A resubmission updates the row in place, so this
  // carries only what the form owns — never stage or status (see data/intake).
  let appId: string
  try {
    appId = await upsertFormApplication(c.env, cycle, applicant)
  } catch (err) {
    console.error('webhook:', err)
    return c.json({ ok: false, error: 'Failed to upsert application' }, 500)
  }

  // Documents (batched). Rows are written 'pending' carrying the final object
  // path and the Drive file to fetch; the doc-sync consumer lands the bytes in
  // the documents bucket and flips them to 'ready' (see driveDocumentRow).
  const documents = readDocuments(form)
  const docsToUpsert = documents.map((d) => driveDocumentRow(appId, d.kind, d.fileId))
  const toEnqueue: DocSyncMessage[] = documents
    .filter((d) => d.fileId)
    .map((d) => ({ application_id: appId, kind: d.kind }))

  await upsertFormDocuments(c.env, docsToUpsert)

  // Best effort, deliberately. A documents row and its queue message cannot be
  // written in one transaction, so the row is the source of truth and the queue
  // is only the fast path — a failed send must not fail the webhook, or Apps
  // Script sees an error and the whole submission is lost. The reconcile sweep
  // re-enqueues anything left 'pending'.
  if (toEnqueue.length > 0 && c.env.DOC_SYNC) {
    try {
      await c.env.DOC_SYNC.sendBatch(toEnqueue.map((body) => ({ body })))
    } catch (err) {
      console.error('doc-sync: enqueue failed, rows left pending for the sweep', err)
    }
  }

  // Responses (batched): match each of the cycle's questions by key or prompt.
  const responsesToUpsert = []
  for (const q of await cycleQuestions(c.env, cycle.id)) {
    const answer = form.answer(q)
    if (answer) responsesToUpsert.push({ application_id: appId, question_id: q.id, answer })
  }
  await upsertFormResponses(c.env, responsesToUpsert)

  return c.json({
    ok: true,
    application_id: appId,
    email: applicant.email,
    ucla_uid: applicant.ucla_uid,
  })
})

/**
 * GET /api/webhooks/drive-status — is the Google credential still alive?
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
webhooksRouter.get('/drive-status', authMiddleware, actorMiddleware, async (c) => {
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

/**
 * GET /api/webhooks/secret?cycle_id — the form's webhook secret (admin), for
 * the live cycle when cycle_id is omitted.
 */
webhooksRouter.get('/secret', authMiddleware, actorMiddleware, async (c) => {
  const [q, err] = readQuery(c, CycleOptionalQuerySchema)
  if (err) return err
  return c.json(await webhookConfig(c.env, c.get('actor'), q.cycle_id))
})

/** POST /api/webhooks/secret/rotate — replace a cycle's webhook secret (admin). */
webhooksRouter.post('/secret/rotate', authMiddleware, actorMiddleware, async (c) => {
  const [payload, err] = await readBody(c, CycleQuerySchema)
  if (err) return err
  return c.json(await rotateWebhookSecret(c.env, c.get('actor'), payload.cycle_id))
})

export default webhooksRouter
