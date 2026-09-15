import { Hono } from 'hono'
import type { AppContext, ApplicationStatus } from '../types'
import {
  CycleQuerySchema,
  CycleStageQuerySchema,
  DeliberationAdvanceSchema,
  DeliberationResetSchema,
  DeliberationVoteSchema,
  DeliberationStatusSchema,
  NotifyCandidatesSchema,
  NotifyRoundCandidatesSchema,
} from '../types'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { requireAdmin } from '../authz/policies'
import { readBody, readQuery } from '../lib/http'
import {
  advancingTemplateType,
  decisionTemplateType,
  deliverDecisionEmails,
  hasDeliverableAddress,
  isAdmissionRound,
  renderDecisionEmail,
  resolveTemplate,
  type OutgoingDecisionEmail,
} from '../lib/decisionEmails'
import { STATUS_LABELS } from '../lib/labels'
import {
  advanceCandidates,
  advanceToNextRound,
  candidateDeliberationDetail,
  castVote,
  cycleName as loadCycleName,
  deliberationAdjustedScores,
  myVotes,
  stageDeliberation,
  loadNotifyTargets,
  recordNotified,
  resetCandidate,
  setCandidateStatus,
} from '../data/deliberation'
import { templatesForCycle } from '../data/templates'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)
router.use('*', actorMiddleware)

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

/** GET /api/deliberation/adjusted?cycle_id&stage — bias-adjusted deliberation scores (staff). */
router.get('/adjusted', async (c) => {
  const [q, err] = readQuery(c, CycleStageQuerySchema)
  if (err) return err
  return c.json(await deliberationAdjustedScores(c.env, c.get('actor'), q.cycle_id, q.stage))
})

/** POST /api/deliberation/candidates/:id/advance — one candidate to the next round (admin). */
router.post('/candidates/:id/advance', async (c) => {
  return c.json({ stage: await advanceToNextRound(c.env, c.get('actor'), c.req.param('id')) })
})

/** PUT /api/deliberation/votes — cast or change the caller's own vote (staff). */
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

/** POST /api/deliberation/advance — batch advance candidates (admin only). */
router.post('/advance', async (c) => {
  const [payload, err] = await readBody(c, DeliberationAdvanceSchema)
  if (err) return err
  await advanceCandidates(c.env, c.get('actor'), payload)
  return c.json({ success: true })
})

/** POST /api/deliberation/status — batch set candidate status (admin only). */
router.post('/status', async (c) => {
  const [payload, err] = await readBody(c, DeliberationStatusSchema)
  if (err) return err
  await setCandidateStatus(c.env, c.get('actor'), payload)
  return c.json({ success: true })
})

/** POST /api/deliberation/reset — reset a candidate's status (admin only). */
router.post('/reset', async (c) => {
  const [payload, err] = await readBody(c, DeliberationResetSchema)
  if (err) return err
  await resetCandidate(c.env, c.get('actor'), payload)
  return c.json({ success: true })
})

/** A 500 that tells the admin email isn't set up, rather than failing on the first send. */
const EMAIL_NOT_CONFIGURED = { detail: 'Email notifications are not configured (missing RESEND_API_KEY).' }

/**
 * POST /api/deliberation/notify — email each candidate their recorded decision
 * (admin only). Candidates with no address, or still undecided in the
 * application round, are skipped.
 */
router.post('/notify', async (c) => {
  // Admin check first, so a member never learns whether email is configured.
  const actor = requireAdmin(c.get('actor'))
  const apiKey = c.env.RESEND_API_KEY
  if (!apiKey) return c.json(EMAIL_NOT_CONFIGURED, 500)

  const [payload, err] = await readBody(c, NotifyCandidatesSchema)
  if (err) return err

  const apps = await loadNotifyTargets(c.env, actor, payload.app_ids)
  // A batch is one cycle's candidates; its templates come from that cycle.
  const cycleId = apps[0]?.cycle_id
  if (!cycleId) return c.json({ success: true, sent: 0, skipped: 0, errors: 0 })

  const cycleName = await loadCycleName(c.env, actor, cycleId)
  const templates = await templatesForCycle(c.env, actor, cycleId)

  let skipped = 0
  const outgoing: OutgoingDecisionEmail[] = []
  for (const app of apps) {
    const undecided = app.status === 'in_progress' && app.stage === 'application'
    const template = resolveTemplate(templates, decisionTemplateType(app.status, app.stage))
    if (!hasDeliverableAddress(app.email) || undecided || !template) {
      skipped++
      continue
    }
    const status = STATUS_LABELS[app.status as ApplicationStatus] || app.status
    outgoing.push({
      appId: app.id,
      message: renderDecisionEmail(template, app.email, app, status, cycleName),
      note: `Decision email sent for stage ${app.stage} via Resend`,
    })
  }

  const { sent, errors } = await deliverDecisionEmails(apiKey, outgoing, (delivered) =>
    recordNotified(c.env, actor, delivered),
  )
  return c.json({ success: true, sent, skipped, errors })
})

/**
 * POST /api/deliberation/notify-round — email a closed round's decisions
 * (admin only): the advancing list gets the next round's invitation (or
 * admission), the rejected list the rejection. Either template may be
 * overridden with what the admin has in the editor.
 */
router.post('/notify-round', async (c) => {
  // Admin check first, so a member never learns whether email is configured.
  const actor = requireAdmin(c.get('actor'))
  const apiKey = c.env.RESEND_API_KEY
  if (!apiKey) return c.json(EMAIL_NOT_CONFIGURED, 500)

  const [payload, err] = await readBody(c, NotifyRoundCandidatesSchema)
  if (err) return err

  const advancing = new Set(payload.advancing_app_ids)
  const allIds = [...new Set([...payload.advancing_app_ids, ...payload.rejected_app_ids])]
  if (allIds.length === 0) return c.json({ success: true, sent: 0, skipped: 0, errors: 0 })

  const apps = await loadNotifyTargets(c.env, actor, allIds)
  const found = new Set(apps.map((a) => a.id))
  // Ids with no application behind them count as skipped.
  let skipped = allIds.filter((id) => !found.has(id)).length
  let errors = 0

  const cycleId = payload.cycle_id || apps[0]?.cycle_id
  if (!cycleId) return c.json({ success: true, sent: 0, skipped, errors: 0 })

  const cycleName = await loadCycleName(c.env, actor, cycleId)
  const templates = await templatesForCycle(c.env, actor, cycleId)
  const advancingTemplate = resolveTemplate(
    templates,
    advancingTemplateType(payload.stage),
    payload.advancing_template_override,
  )
  const rejectedTemplate = resolveTemplate(templates, 'rejected', payload.rejected_template_override)
  const advancingStatus = isAdmissionRound(payload.stage) ? 'Accepted' : 'Advanced'

  const outgoing: OutgoingDecisionEmail[] = []
  for (const app of apps) {
    const otherCycle = Boolean(payload.cycle_id) && app.cycle_id !== payload.cycle_id
    const alreadyNotified = payload.skip_already_notified && Boolean(app.decision_notified_at)
    if (otherCycle || alreadyNotified) {
      skipped++
      continue
    }
    // An address that can't receive mail is both skipped and an error to report.
    if (!hasDeliverableAddress(app.email)) {
      skipped++
      errors++
      continue
    }
    const isAdvancing = advancing.has(app.id)
    const template = isAdvancing ? advancingTemplate : rejectedTemplate
    if (!template) {
      skipped++
      continue
    }
    outgoing.push({
      appId: app.id,
      message: renderDecisionEmail(template, app.email, app, isAdvancing ? advancingStatus : 'Rejected', cycleName),
      note: `Decision email sent (${isAdvancing ? 'advancing' : 'rejected'}) for round ${payload.stage} via Resend`,
    })
  }

  const delivery = await deliverDecisionEmails(apiKey, outgoing, (delivered) =>
    recordNotified(c.env, actor, delivered),
  )
  return c.json({ success: true, sent: delivery.sent, skipped, errors: errors + delivery.errors })
})

export default router
