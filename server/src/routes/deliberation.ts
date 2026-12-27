import { Hono } from 'hono'
import type { AppContext } from '../types'
import {
  CycleQuerySchema,
  CycleStageQuerySchema,
  CandidateAdvanceSchema,
  DeliberationAdvanceSchema,
  DeliberationFlagSchema,
  DeliberationResetSchema,
  DeliberationVoteSchema,
  DeliberationStatusSchema,
  NotifyRoundCandidatesSchema,
} from '../types'
import { authMiddleware } from '../middleware/auth'
import { costlyLimit } from '../middleware/rateLimit'
import { actorMiddleware } from '../authz/actor'
import { requireAdmin } from '../authz/policies'
import { readBody, readQuery } from '../lib/http'
import { previewRoundEmails, sendRoundEmails } from '../lib/decisionEmails'
import {
  advanceCandidates,
  advanceToNextRound,
  candidateDeliberationDetail,
  castVote,
  deliberationVoteTally,
  myVotes,
  stageDeliberation,
  resetCandidate,
  setCandidateStatus,
  setFlag,
} from '../data/deliberation'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)
router.use('*', actorMiddleware)

/**
 * POST /api/deliberation/advance: Batch advance candidates (admin only).
 */
/** GET /api/deliberation/roster?cycle_id&stage — the round's roster with headshots (admin). */
router.get('/roster', async (c) => {
  const [q, err] = readQuery(c, CycleStageQuerySchema)
  if (err) return err
  return c.json(await stageDeliberation(c.env, c.get('actor'), q.cycle_id, q.stage))
})

/** GET /api/deliberation/candidates/:id — one candidate's reviews, answers and resumes (admin). */
router.get('/candidates/:id', async (c) => {
  return c.json(await candidateDeliberationDetail(c.env, c.get('actor'), c.req.param('id')))
})

/** GET /api/deliberation/votes/tally?cycle_id&stage — Yes and No votes per candidate (staff). */
router.get('/votes/tally', async (c) => {
  const [q, err] = readQuery(c, CycleStageQuerySchema)
  if (err) return err
  return c.json(await deliberationVoteTally(c.env, c.get('actor'), q.cycle_id, q.stage))
})

/** POST /api/deliberation/candidates/:id/advance — one candidate to the next round (admin). */
router.post('/candidates/:id/advance', async (c) => {
  const [payload, err] = await readBody(c, CandidateAdvanceSchema)
  if (err) return err
  return c.json({ stage: await advanceToNextRound(c.env, c.get('actor'), c.req.param('id'), payload.from_stage) })
})

/** PUT /api/deliberation/candidates/:id/flag — set or clear this round's flag (admin, #165). */
router.put('/candidates/:id/flag', async (c) => {
  const [payload, err] = await readBody(c, DeliberationFlagSchema)
  if (err) return err
  return c.json(await setFlag(c.env, c.get('actor'), c.req.param('id'), payload))
})

/** PUT /api/deliberation/votes — cast, change or remove the caller's own vote (staff). */
router.put('/votes', async (c) => {
  const [payload, err] = await readBody(c, DeliberationVoteSchema)
  if (err) return err
  return c.json(await castVote(c.env, c.get('actor'), payload))
})

/** GET /api/deliberation/votes/mine?cycle_id — the caller's own votes (staff). */
router.get('/votes/mine', async (c) => {
  const [q, err] = readQuery(c, CycleQuerySchema)
  if (err) return err
  return c.json(await myVotes(c.env, c.get('actor'), q.cycle_id))
})

router.post('/advance', async (c) => {
  const [payload, err] = await readBody(c, DeliberationAdvanceSchema)
  if (err) return err
  return c.json({ success: true, changed: await advanceCandidates(c.env, c.get('actor'), payload) })
})

/**
 * POST /api/deliberation/status: Batch set candidate status (admin only).
 */
router.post('/status', async (c) => {
  const [payload, err] = await readBody(c, DeliberationStatusSchema)
  if (err) return err
  return c.json({ success: true, changed: await setCandidateStatus(c.env, c.get('actor'), payload) })
})

/**
 * POST /api/deliberation/reset: Reset candidate status (admin only).
 */
router.post('/reset', async (c) => {
  const [payload, err] = await readBody(c, DeliberationResetSchema)
  if (err) return err
  await resetCandidate(c.env, c.get('actor'), payload)
  return c.json({ success: true })
})

/** POST /api/deliberation/notify-round — email a round's decisions (admin). */
router.post('/notify-round', costlyLimit, async (c) => {
  // Admin check first, so a member never learns whether email is configured.
  const actor = requireAdmin(c.get('actor'))
  if (!c.env.RESEND_API_KEY) {
    return c.json({ detail: 'Email notifications are not configured (missing RESEND_API_KEY).' }, 500)
  }
  const [payload, err] = await readBody(c, NotifyRoundCandidatesSchema)
  if (err) return err
  return c.json({ success: true, ...(await sendRoundEmails(c.env, actor, c.env.RESEND_API_KEY, payload)) })
})

/** POST /api/deliberation/notify-round/preview — what that same request would send (admin). */
router.post('/notify-round/preview', async (c) => {
  const actor = requireAdmin(c.get('actor'))
  const [payload, err] = await readBody(c, NotifyRoundCandidatesSchema)
  if (err) return err
  return c.json(await previewRoundEmails(c.env, actor, payload))
})

export default router
