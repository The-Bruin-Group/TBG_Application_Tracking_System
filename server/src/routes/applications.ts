import { Hono } from 'hono'
import type { AppContext } from '../types'
import {
  ApplicationSubmissionSchema,
  ApplicationUpdateSchema,
  ApplicationImportRequestSchema,
  ContactInfoSchema,
  CycleQuerySchema,
  DuplicateDismissSchema,
  DuplicateKeepSchema,
  WithdrawSchema,
} from '../types'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { readBody, readQuery } from '../lib/http'
import { driveConfigured } from '../lib/drive'
import { applicationResponses, applicationReviews, listApplications } from '../data/applicants'
import {
  findMyApplication,
  submitApplication,
  updateApplication,
  updateContactInfo,
  withdrawMyApplication,
} from '../data/applications'
import { dismissDuplicate, keepOneDuplicate, listDuplicates } from '../data/duplicates'
import { existingForImport, importApplications } from '../data/intake'

const router = new Hono<AppContext>()

router.use('*', authMiddleware, actorMiddleware)

/** GET /api/applications?cycle_id — the Applicants screen: every application in a cycle (staff). */
router.get('/', async (c) => {
  const [q, err] = readQuery(c, CycleQuerySchema)
  if (err) return err
  return c.json(await listApplications(c.env, c.get('actor'), q.cycle_id))
})

/** GET /api/applications/:id/responses — the written answers (staff, or the applicant). */
router.get('/:id/responses', async (c) => {
  return c.json(await applicationResponses(c.env, c.get('actor'), c.req.param('id')))
})

/** GET /api/applications/:id/reviews — reviews of it: all for an admin, a member's own for a member. */
router.get('/:id/reviews', async (c) => {
  return c.json(await applicationReviews(c.env, c.get('actor'), c.req.param('id')))
})

/** GET /api/applications/existing?cycle_id — ids, UIDs and emails already in a cycle (admin; import modal). */
router.get('/existing', async (c) => {
  const [q, err] = readQuery(c, CycleQuerySchema)
  if (err) return err
  return c.json(await existingForImport(c.env, c.get('actor'), q.cycle_id))
})

/** GET /api/applications/duplicates?cycle_id — applications that look like one person (admin, #178). */
router.get('/duplicates', async (c) => {
  const [q, err] = readQuery(c, CycleQuerySchema)
  if (err) return err
  return c.json(await listDuplicates(c.env, c.get('actor'), q.cycle_id))
})

/** POST /api/applications/duplicates/dismiss — mark a pair as different people (admin). */
router.post('/duplicates/dismiss', async (c) => {
  const [payload, err] = await readBody(c, DuplicateDismissSchema)
  if (err) return err
  await dismissDuplicate(c.env, c.get('actor'), payload.application_ids)
  return c.body(null, 204)
})

/** POST /api/applications/duplicates/keep — keep one application, withdraw the other (admin). */
router.post('/duplicates/keep', async (c) => {
  const [payload, err] = await readBody(c, DuplicateKeepSchema)
  if (err) return err
  await keepOneDuplicate(c.env, c.get('actor'), payload)
  return c.body(null, 204)
})

/** GET /api/applications/mine?cycle_id= — the caller's own application, or null. */
router.get('/mine', async (c) => {
  return c.json(await findMyApplication(c.env, c.get('actor'), c.req.query('cycle_id') || undefined))
})

/** POST /api/applications/withdraw — the applicant withdraws from a cycle. */
router.post('/withdraw', async (c) => {
  const [payload, err] = await readBody(c, WithdrawSchema)
  if (err) return err
  return c.json(await withdrawMyApplication(c.env, c.get('actor'), payload.cycle_id, payload.reason))
})

/** PATCH /api/applications/:id/contact — correct the email and phone (applicant or admin). */
router.patch('/:id/contact', async (c) => {
  const [payload, err] = await readBody(c, ContactInfoSchema)
  if (err) return err
  await updateContactInfo(c.env, c.get('actor'), c.req.param('id'), payload)
  return c.body(null, 204)
})

/** POST /api/applications — the applicant submits their application. */
router.post('/', async (c) => {
  const [payload, err] = await readBody(c, ApplicationSubmissionSchema)
  if (err) return err
  return c.json(await submitApplication(c.env, c.get('actor'), payload), 201)
})

/** PATCH /api/applications/:id — edit the form until the deadline (admins: any time). */
router.patch('/:id', async (c) => {
  const [payload, err] = await readBody(c, ApplicationUpdateSchema)
  if (err) return err
  return c.json(await updateApplication(c.env, c.get('actor'), c.req.param('id'), payload))
})

/** POST /api/applications/import — admin spreadsheet import. */
router.post('/import', async (c) => {
  const [payload, err] = await readBody(c, ApplicationImportRequestSchema)
  if (err) return err

  const { result, toEnqueue } = await importApplications(c.env, c.get('actor'), payload)

  // Without the Drive secrets every message would fail and retry its way into
  // the DLQ, spending queue operations for nothing. The rows are written
  // 'pending' either way; the sweep sends them once the secrets are set.
  if (toEnqueue.length > 0 && !driveConfigured(c.env)) {
    console.error(`doc-sync: Google OAuth secrets not set, ${toEnqueue.length} document(s) left pending`)
    return c.json({ ...result, enqueued_documents: 0 })
  }

  // Best effort, in batches of 100 (the queue's limit). The documents rows are
  // the source of truth; the reconcile sweep re-enqueues anything left pending.
  if (toEnqueue.length > 0 && c.env.DOC_SYNC) {
    for (let b = 0; b < toEnqueue.length; b += 100) {
      const chunk = toEnqueue.slice(b, b + 100)
      try {
        await c.env.DOC_SYNC.sendBatch(chunk.map((body) => ({ body })))
      } catch (e) {
        console.error('doc-sync: enqueue failed, rows left pending for reconcile sweep', e)
      }
    }
  }

  return c.json(result)
})

export default router
