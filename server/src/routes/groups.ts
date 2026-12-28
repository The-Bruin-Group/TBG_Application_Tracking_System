import { Hono } from 'hono'
import type { AppContext } from '../types'
import { CycleStageQuerySchema } from '../types'
import {
  ClaimGroupSchema,
  ClearNotCheckedInSchema,
  CreateGroupSchema,
  CreateMakeupGroupSchema,
  DrawSessionSchema,
  GenerateGroupsSchema,
  GroupNoteSaveSchema,
  GroupNotesQuerySchema,
  MoveGroupMemberSchema,
  RemoveGroupMemberSchema,
  ResetGroupsSchema,
  SwapGroupMembersSchema,
  UpdateMakeupGroupSchema,
} from '../types'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { readBody, readQuery } from '../lib/http'
import {
  claimGroup,
  clearNotCheckedIn,
  createGroup,
  createMakeupGroup,
  deleteGroup,
  drawSession,
  generateGroups,
  groupableApplicants,
  listGroups,
  makeupApplicationIds,
  moveGroupMember,
  removeGroupMember,
  resetGroups,
  swapGroupMembers,
  updateMakeupGroup,
} from '../data/groups'
import { groupNotesForApplicant, myGroupNote, saveGroupNote } from '../data/groupNotes'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)
router.use('*', actorMiddleware)

/** GET /api/groups?cycle_id&stage — a round's groups with members and hosts (staff). */
router.get('/', async (c) => {
  const [q, err] = readQuery(c, CycleStageQuerySchema)
  if (err) return err
  return c.json(await listGroups(c.env, c.get('actor'), q.cycle_id, q.stage))
})

/** GET /api/groups/groupable?cycle_id&stage — applicants who could be grouped (admin). */
router.get('/groupable', async (c) => {
  const [q, err] = readQuery(c, CycleStageQuerySchema)
  if (err) return err
  return c.json(await groupableApplicants(c.env, c.get('actor'), q.cycle_id, q.stage))
})

/** POST /api/groups/draw-session — draw one session's groups, or start them over (admin only). */
router.post('/draw-session', async (c) => {
  const [payload, err] = await readBody(c, DrawSessionSchema)
  if (err) return err
  return c.json(await drawSession(c.env, c.get('actor'), payload))
})

/** POST /api/groups: make one group from hand-picked applicants (admin only). */
router.post('/', async (c) => {
  const [payload, err] = await readBody(c, CreateGroupSchema)
  if (err) return err
  return c.json(await createGroup(c.env, c.get('actor'), payload), 201)
})

/** DELETE /api/groups/:id: remove an empty group, make-up or not (admin only). */
router.delete('/:id{[0-9a-fA-F-]{36}}', async (c) => {
  await deleteGroup(c.env, c.get('actor'), c.req.param('id'), c.req.query('delete_notes') === 'true')
  return c.body(null, 204)
})

/** POST /api/groups/generate: draw groups for everyone not in one yet (admin only). */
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

/** GET /api/groups/makeup?cycle_id&stage — application ids seated in make-up groups (staff). */
router.get('/makeup', async (c) => {
  const [q, err] = readQuery(c, CycleStageQuerySchema)
  if (err) return err
  return c.json(await makeupApplicationIds(c.env, c.get('actor'), q.cycle_id, q.stage))
})

/** POST /api/groups/makeup: add a group for people who missed the round (admin only). */
router.post('/makeup', async (c) => {
  const [payload, err] = await readBody(c, CreateMakeupGroupSchema)
  if (err) return err
  return c.json(await createMakeupGroup(c.env, c.get('actor'), payload), 201)
})

/** PATCH /api/groups/makeup/:id: change its time and place (admin only). */
router.patch('/makeup/:id{[0-9a-fA-F-]{36}}', async (c) => {
  const [payload, err] = await readBody(c, UpdateMakeupGroupSchema)
  if (err) return err
  await updateMakeupGroup(c.env, c.get('actor'), c.req.param('id'), payload)
  return c.body(null, 204)
})

/** GET /api/groups/notes?application_id — notes on that applicant's showcase group (staff; members see only their own). */
router.get('/notes', async (c) => {
  const [q, err] = readQuery(c, GroupNotesQuerySchema)
  if (err) return err
  return c.json(await groupNotesForApplicant(c.env, c.get('actor'), q.application_id))
})

/** GET /api/groups/:id/note — the caller's own note on a group (staff). */
router.get('/:id{[0-9a-fA-F-]{36}}/note', async (c) => {
  return c.json(await myGroupNote(c.env, c.get('actor'), c.req.param('id')))
})

/** PUT /api/groups/:id/note — save the caller's own note; blank deletes it (staff). */
router.put('/:id{[0-9a-fA-F-]{36}}/note', async (c) => {
  const [payload, err] = await readBody(c, GroupNoteSaveSchema)
  if (err) return err
  await saveGroupNote(c.env, c.get('actor'), c.req.param('id'), payload.notes)
  return c.body(null, 204)
})

export default router
