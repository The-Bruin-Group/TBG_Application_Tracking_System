import { Hono } from 'hono'
import { z } from 'zod'
import type { AppContext } from '../types'
import {
  PairwiseAssignmentsSchema,
  PairwisePruneSchema,
  PairwiseQueueQuerySchema,
  PairwiseReassignReviewerSchema,
  PairwiseRebalanceSchema,
  PairwiseSubmitSchema,
} from '../types'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { notFound } from '../authz/errors'
import { readBody, readQuery } from '../lib/http'
import { pairwiseQueue } from '../data/grading'
import {
  createAssignments,
  pairwiseSnapshotBody,
  prune,
  reassignReviewer,
  rebalance,
  submitComparison,
} from '../data/pairwise'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)
router.use('*', actorMiddleware)

/** GET /api/pairwise/queue?cycle_id&reviewer_id — a pairwise queue (staff; reviewer_id is admin-only). */
router.get('/queue', async (c) => {
  const [query, err] = readQuery(c, PairwiseQueueQuerySchema)
  if (err) return err
  return c.json(await pairwiseQueue(c.env, c.get('actor'), query.cycle_id, query.reviewer_id))
})

/**
 * GET /api/pairwise/snapshot?cycle_id — everything the admin pairwise tools
 * plan from, streamed through unparsed (admin).
 */
router.get('/snapshot', async (c) => {
  const [query, err] = readQuery(c, PairwiseQueueQuerySchema.pick({ cycle_id: true }))
  if (err) return err
  const body = await pairwiseSnapshotBody(c.env, c.get('actor'), query.cycle_id)
  return new Response(body, { headers: { 'Content-Type': 'application/json' } })
})

/** POST /api/pairwise/assignments: insert planned comparisons (admin only). */
router.post('/assignments', async (c) => {
  const [payload, err] = await readBody(c, PairwiseAssignmentsSchema)
  if (err) return err
  return c.json(await createAssignments(c.env, c.get('actor'), payload))
})

/** POST /api/pairwise/rebalance: level reviewer load by moving open comparisons (admin only). */
router.post('/rebalance', async (c) => {
  const [payload, err] = await readBody(c, PairwiseRebalanceSchema)
  if (err) return err
  return c.json(await rebalance(c.env, c.get('actor'), payload))
})

/** POST /api/pairwise/prune: drop open comparisons beyond target coverage (admin only). */
router.post('/prune', async (c) => {
  const [payload, err] = await readBody(c, PairwisePruneSchema)
  if (err) return err
  return c.json(await prune(c.env, c.get('actor'), payload))
})

/** POST /api/pairwise/reassign-reviewer: hand one reviewer's open comparisons to others (admin only). */
router.post('/reassign-reviewer', async (c) => {
  const [payload, err] = await readBody(c, PairwiseReassignReviewerSchema)
  if (err) return err
  return c.json(await reassignReviewer(c.env, c.get('actor'), payload))
})

/** POST /api/pairwise/comparisons/:id/submit: submit a comparison's winner (own, or admin). */
router.post('/comparisons/:id/submit', async (c) => {
  const id = c.req.param('id')
  if (!z.string().uuid().safeParse(id).success) throw notFound('Comparison not found')

  const [payload, err] = await readBody(c, PairwiseSubmitSchema)
  if (err) return err
  return c.json(await submitComparison(c.env, c.get('actor'), id, payload))
})

export default router
