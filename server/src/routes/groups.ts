import { Hono } from 'hono'
import type { AppContext } from '../types'
import { CycleStageQuerySchema } from '../types'
import {
  ClaimGroupSchema,
  ClearNotCheckedInSchema,
  GenerateGroupsSchema,
  MoveGroupMemberSchema,
  RemoveGroupMemberSchema,
  ResetGroupsSchema,
  SwapGroupMembersSchema,
} from '../types'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { readBody, readQuery } from '../lib/http'
import {
  claimGroup,
  clearNotCheckedIn,
  generateGroups,
  groupableApplicants,
  listGroups,
  moveGroupMember,
  removeGroupMember,
  resetGroups,
  swapGroupMembers,
} from '../data/groups'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)
router.use('*', actorMiddleware)

/** GET /api/groups?cycle_id&stage — a round's groups with members and hosts (staff). */
router.get('/', async (c) => {
  const [q, err] = readQuery(c, CycleStageQuerySchema)
  if (err) return err
  return c.json(await listGroups(c.env, c.get('actor'), q.cycle_id, q.stage))
})

/** GET /api/groups/groupable?cycle_id&stage — applicants who could be grouped (staff). */
router.get('/groupable', async (c) => {
  const [q, err] = readQuery(c, CycleStageQuerySchema)
  if (err) return err
  return c.json(await groupableApplicants(c.env, c.get('actor'), q.cycle_id, q.stage))
})

/** POST /api/groups/generate: draw the round's groups (admin only). */
router.post('/generate', async (c) => {
  const [payload, err] = await readBody(c, GenerateGroupsSchema)
  if (err) return err
  return c.json(await generateGroups(c.env, c.get('actor'), payload))
})

/** POST /api/groups/claim: the caller hosts a group (staff only). */
router.post('/claim', async (c) => {
  const [payload, err] = await readBody(c, ClaimGroupSchema)
  if (err) return err
  return c.json(await claimGroup(c.env, c.get('actor'), payload))
})

/** POST /api/groups/reset: wipe the round's groups (admin only). */
router.post('/reset', async (c) => {
  const [payload, err] = await readBody(c, ResetGroupsSchema)
  if (err) return err
  return c.json(await resetGroups(c.env, c.get('actor'), payload))
})

/**
 * POST /api/groups/move: move one applicant into another group for the round,
 * or place one who has no group yet (admin only). The surgical alternative to
 * /reset + /generate, which wipes the whole round.
 */
router.post('/move', async (c) => {
  const [payload, err] = await readBody(c, MoveGroupMemberSchema)
  if (err) return err
  return c.json(await moveGroupMember(c.env, c.get('actor'), payload))
})

/**
 * POST /api/groups/remove: take one applicant out of their group for the round
 * — the no-show pool (admin only). They stay in the round, so re-seating a late
 * arrival is an ordinary /move.
 */
router.post('/remove', async (c) => {
  const [payload, err] = await readBody(c, RemoveGroupMemberSchema)
  if (err) return err
  return c.json(await removeGroupMember(c.env, c.get('actor'), payload))
})

/**
 * POST /api/groups/clear-no-shows: every applicant with no check-in out of the
 * round's groups, in one call (admin only).
 */
router.post('/clear-no-shows', async (c) => {
  const [payload, err] = await readBody(c, ClearNotCheckedInSchema)
  if (err) return err
  return c.json(await clearNotCheckedIn(c.env, c.get('actor'), payload))
})

/**
 * POST /api/groups/swap: two applicants trade groups (admin only). Unlike
 * /move this works when the other group is full, because it is net-zero.
 */
router.post('/swap', async (c) => {
  const [payload, err] = await readBody(c, SwapGroupMembersSchema)
  if (err) return err
  return c.json(await swapGroupMembers(c.env, c.get('actor'), payload))
})

export default router
