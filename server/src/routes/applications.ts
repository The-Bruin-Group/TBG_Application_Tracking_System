import { Hono } from 'hono'
import type { AppContext } from '../types'
import {
  ApplicationSubmissionSchema,
  ApplicationUpdateSchema,
  ApplicationImportRequestSchema,
} from '../types'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { readBody } from '../lib/http'
import { advanceApplication, submitApplication, updateApplication } from '../data/applications'
import { importApplications } from '../data/intake'

const router = new Hono<AppContext>()

router.use('*', authMiddleware, actorMiddleware)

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

/** POST /api/applications/:id/advance — admin moves one applicant to the next round. */
router.post('/:id/advance', async (c) => {
  return c.json(await advanceApplication(c.env, c.get('actor'), c.req.param('id')))
})

/** POST /api/applications/import — admin spreadsheet import. */
router.post('/import', async (c) => {
  const [payload, err] = await readBody(c, ApplicationImportRequestSchema)
  if (err) return err

  const { result, toEnqueue } = await importApplications(c.env, c.get('actor'), payload)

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
