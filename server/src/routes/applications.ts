import { Hono } from 'hono'
import type { AppContext } from '../types'
import {
  ApplicationSubmissionSchema,
  ApplicationUpdateSchema,
  ContactInfoSchema,
  CycleQuerySchema,
  DuplicateDismissSchema,
  DuplicateKeepSchema,
  WithdrawSchema,
} from '../types'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { readBody, readQuery } from '../lib/http'
import { applicationResponses, applicationReviews, listApplications } from '../data/applicants'
import {
  findMyApplication,
  submitApplication,
  updateApplication,
  updateContactInfo,
  withdrawMyApplication,
} from '../data/applications'
import { dismissDuplicate, keepOneDuplicate, listDuplicates } from '../data/duplicates'

const router = new Hono<AppContext>()

router.use('*', authMiddleware, actorMiddleware)

/** GET /api/applications?cycle_id — the Applicants screen: every application in a cycle (staff). */
router.get('/', async (c) => {
  const [q, err] = readQuery(c, CycleQuerySchema)
  if (err) return err
  return c.json(await listApplications(c.env, c.get('actor'), q.cycle_id))
})

/** GET /api/applications/:id/responses — the written answers (admins, or the applicant). */
router.get('/:id/responses', async (c) => {
  return c.json(await applicationResponses(c.env, c.get('actor'), c.req.param('id')))
})

/** GET /api/applications/:id/reviews — reviews of it: all for an admin, a member's own for a member. */
router.get('/:id/reviews', async (c) => {
  return c.json(await applicationReviews(c.env, c.get('actor'), c.req.param('id')))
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

export default router
