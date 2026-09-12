import { Hono } from 'hono'
import { z } from 'zod'
import type { AppContext } from '../types'
import { ApplicantPoolEnum, StageEnum } from '../types'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { readQuery } from '../lib/http'
import {
  adjustedScores,
  applicationRankings,
  applicationScores,
  pairwiseReviewerProgress,
  reviewerProgress,
  roundReviewNotes,
} from '../data/scoring'

const router = new Hono<AppContext>()

router.use('*', authMiddleware, actorMiddleware)

const Cycle = z.object({ cycle_id: z.string().uuid() })
const CycleStage = Cycle.extend({ stage: StageEnum })
const CycleOptStage = Cycle.extend({ stage: StageEnum.optional() })
const CyclePool = Cycle.extend({ pool: ApplicantPoolEnum.optional() })

/** Every route here is staff only; the checks live in data/scoring. */

router.get('/application-scores', async (c) => {
  const [q, err] = readQuery(c, CycleOptStage)
  if (err) return err
  return c.json(await applicationScores(c.env, c.get('actor'), q.cycle_id, q.stage))
})

router.get('/rankings', async (c) => {
  const [q, err] = readQuery(c, CyclePool)
  if (err) return err
  return c.json(await applicationRankings(c.env, c.get('actor'), q.cycle_id, q.pool))
})

router.get('/reviewer-progress', async (c) => {
  const [q, err] = readQuery(c, Cycle)
  if (err) return err
  return c.json(await reviewerProgress(c.env, c.get('actor'), q.cycle_id))
})

router.get('/pairwise-progress', async (c) => {
  const [q, err] = readQuery(c, CyclePool)
  if (err) return err
  return c.json(await pairwiseReviewerProgress(c.env, c.get('actor'), q.cycle_id, q.pool))
})

router.get('/adjusted', async (c) => {
  const [q, err] = readQuery(c, CycleStage)
  if (err) return err
  return c.json(await adjustedScores(c.env, c.get('actor'), q.cycle_id, q.stage))
})

router.get('/notes', async (c) => {
  const [q, err] = readQuery(c, CycleStage)
  if (err) return err
  return c.json(await roundReviewNotes(c.env, c.get('actor'), q.cycle_id, q.stage))
})

export default router
