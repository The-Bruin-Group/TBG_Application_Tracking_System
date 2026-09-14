import { Hono } from 'hono'
import type { AppContext } from '../types'
import {
  ClaimGroupSchema,
  GenerateGroupsSchema,
  MoveGroupMemberSchema,
  ResetGroupsSchema,
} from '../types'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { readBody } from '../lib/http'
import { claimGroup, generateGroups, moveGroupMember, resetGroups } from '../data/groups'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)
router.use('*', actorMiddleware)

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

export default router
