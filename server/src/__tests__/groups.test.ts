import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { SERVICE_KEY, answerUsers, call, eqFilter, pgrst, pgrstError, user } from './support/worker'

const ADMIN = user('admin')
const MEMBER = user('member')
const INACTIVE_MEMBER = user('member', false)
const APPLICANT = user('applicant')
const USERS = [ADMIN, MEMBER, INACTIVE_MEMBER, APPLICANT]

const CYCLE_ID = crypto.randomUUID()
const GROUP_ID = crypto.randomUUID()
const APP_ID = crypto.randomUUID()
const APP_B_ID = crypto.randomUUID()

interface Captured {
  rpcs: { name: string; body: any }[]
  writes: { method: string; url: string; body: any }[]
  headers: Headers[]
}
let captured: Captured
/** What a read or write of pnm_groups answers. */
let groupRows: unknown[]
let makeupSessions: unknown[]
/** What the group delete answers: false when there is no such group. */
let deleteResult: boolean
let rpcError: { code: string; message: string } | null

const RESULTS: Record<string, unknown> = {
  draw_pnm_groups: { groups_created: 4, applicants_assigned: 19 },
  draw_session_groups: { groups_created: 2, applicants_assigned: 9 },
  claim_pnm_group_for_actor: { group_id: GROUP_ID, stage: 'coffee_chat', assignments_created: 5 },
  reset_pnm_groups: { groups_removed: 4 },
  move_pnm_group_member_for_actor: {
    moved: true, from_group_id: 'g-old', to_group_id: GROUP_ID, to_group_pool: 'freshman',
    assignments_removed: 1, assignments_created: 2,
  },
  remove_pnm_group_member_for_actor: {
    removed: true, from_group_id: 'g-old', assignments_removed: 2,
  },
  clear_not_checked_in_pnm_members_for_actor: {
    removed: 7, assignments_removed: 9, application_ids: [APP_ID, APP_B_ID],
  },
  create_makeup_pnm_group_for_actor: {
    group_id: GROUP_ID, label: 'Coffee Chat Make-up 1', applicants_assigned: 2,
  },
  create_pnm_group_for_actor: {
    group_id: GROUP_ID, label: 'Group Showcase Group 1', applicants_assigned: 2,
  },
  swap_pnm_group_members_for_actor: {
    swapped: true,
    a_from_group_id: 'g-a', a_to_group_id: 'g-b', a_from_group_pool: 'mixed',
    b_from_group_id: 'g-b', b_to_group_id: 'g-a', b_from_group_pool: 'mixed',
    assignments_removed: 2, assignments_created: 2,
  },
}

const realFetch = globalThis.fetch

function installStub() {
  captured = { rpcs: [], writes: [], headers: [] }
  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    captured.headers.push(new Headers(init?.headers))

    if (url.includes('/rest/v1/users')) return answerUsers(url, init, USERS)

    const rpc = url.match(/\/rest\/v1\/rpc\/([a-z_]+)/)
    if (rpc) {
      captured.rpcs.push({ name: rpc[1], body: JSON.parse(init!.body as string) })
      if (rpcError) return pgrstError(400, rpcError)
      const result = rpc[1] === 'delete_pnm_group_for_actor' ? deleteResult : RESULTS[rpc[1]] ?? null
      return new Response(JSON.stringify(result), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/rest/v1/round_sessions')) return pgrst(init, makeupSessions)
    if (url.includes('/rest/v1/pnm_groups')) {
      const method = init?.method ?? 'GET'
      if (method !== 'GET') captured.writes.push({ method, url, body: init?.body ? JSON.parse(init.body as string) : null })
      return pgrst(init, groupRows)
    }
    return pgrst(init, null)
  }) as typeof fetch
}

const GENERATE = { cycle_id: CYCLE_ID, stage: 'coffee_chat', groups: 4 }
const DRAW_SESSION = { session_id: GROUP_ID, groups: 2 }
const CLAIM = { group_id: GROUP_ID }
const RESET = { cycle_id: CYCLE_ID, stage: 'coffee_chat' }
const MOVE = { application_id: APP_ID, to_group_id: GROUP_ID }
const REMOVE = { application_id: APP_ID, stage: 'coffee_chat' }
const CLEAR = { cycle_id: CYCLE_ID, stage: 'coffee_chat' }
const SWAP = { application_a_id: APP_ID, application_b_id: APP_B_ID, stage: 'coffee_chat' }

const MAKEUP = {
  cycle_id: CYCLE_ID, stage: 'coffee_chat', application_ids: [APP_ID, APP_B_ID],
  scheduled_at: '2027-01-20T02:00:00.000Z', location: 'Kerckhoff',
}
const HAND_MADE = { cycle_id: CYCLE_ID, stage: 'group_showcase', application_ids: [APP_ID, APP_B_ID] }
const DETAILS = { scheduled_at: null, location: ' ' }

describe('groups', () => {
  beforeEach(() => {
    clearActorCache()
    rpcError = null
    groupRows = []
    makeupSessions = []
    deleteResult = true
    installStub()
  })

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('401 without a token', async () => {
    assert.equal((await call('POST', '/api/groups/claim', null, CLAIM)).status, 401)
  })

  it('every write is admin only — a member gets 403 and nothing is called', async () => {
    for (const [path, body] of [
      ['generate', GENERATE], ['reset', RESET], ['move', MOVE],
      ['remove', REMOVE], ['clear-no-shows', CLEAR], ['swap', SWAP], ['makeup', MAKEUP], ['draw-session', DRAW_SESSION],
    ] as const) {
      const res = await call('POST', `/api/groups/${path}`, MEMBER.id, body)
      assert.equal(res.status, 403, path)
      assert.deepEqual(await res.json(), { detail: 'admin only' })
    }
    assert.equal(captured.rpcs.length, 0)
  })

  it('claim is staff only — applicants and deactivated members get 403', async () => {
    for (const who of [APPLICANT, INACTIVE_MEMBER]) {
      assert.equal((await call('POST', '/api/groups/claim', who.id, CLAIM)).status, 403)
    }
    assert.equal(captured.rpcs.length, 0)
  })

  it('claim makes the actor the host — the service-role entry point, with the actor\'s id', async () => {
    const res = await call('POST', '/api/groups/claim', MEMBER.id, { ...CLAIM, member_id: ADMIN.id })
    assert.equal(res.status, 200)
    assert.deepEqual(captured.rpcs, [{ name: 'claim_pnm_group_for_actor', body: { p_group: GROUP_ID, p_actor: MEMBER.id } }])
    assert.deepEqual(await res.json(), { group_id: GROUP_ID, stage: 'coffee_chat', assignments_created: 5 })
  })

  it('move records the admin as the actor', async () => {
    const res = await call('POST', '/api/groups/move', ADMIN.id, MOVE)
    assert.equal(res.status, 200)
    assert.deepEqual(captured.rpcs, [{
      name: 'move_pnm_group_member_for_actor',
      body: { p_application: APP_ID, p_to_group: GROUP_ID, p_actor: ADMIN.id },
    }])
    assert.deepEqual(await res.json(), RESULTS.move_pnm_group_member_for_actor)
  })

  it('generate and reset pass their arguments through and shape the result as before', async () => {
    const gen = await call('POST', '/api/groups/generate', ADMIN.id, GENERATE)
    assert.deepEqual(await gen.json(), { groups_created: 4, applicants_assigned: 19 })
    const reset = await call('POST', '/api/groups/reset', ADMIN.id, RESET)
    assert.deepEqual(await reset.json(), { groups_removed: 4 })
    assert.deepEqual(captured.rpcs.map((r) => r.name), ['draw_pnm_groups', 'reset_pnm_groups'])
    assert.deepEqual(captured.rpcs[0].body, { p_cycle: CYCLE_ID, p_stage: 'coffee_chat', p_groups: 4 })
  })

  it("a session's draw starts over, and drops notes, only when asked", async () => {
    const drawn = await call('POST', '/api/groups/draw-session', ADMIN.id, DRAW_SESSION)
    assert.deepEqual(await drawn.json(), { groups_created: 2, applicants_assigned: 9 })
    await call('POST', '/api/groups/draw-session', ADMIN.id, { session_id: GROUP_ID, redraw: true, delete_notes: true })
    assert.deepEqual(captured.rpcs.map((r) => r.body), [
      { p_session: GROUP_ID, p_groups: 2, p_redraw: false, p_delete_notes: false },
      { p_session: GROUP_ID, p_groups: null, p_redraw: true, p_delete_notes: true },
    ])
  })

  it('reset keeps group notes unless told otherwise, and says so with a 409', async () => {
    await call('POST', '/api/groups/reset', ADMIN.id, RESET)
    await call('POST', '/api/groups/reset', ADMIN.id, { ...RESET, delete_notes: true })
    assert.deepEqual(captured.rpcs.map((r) => r.body.p_delete_notes), [false, true])

    rpcError = { code: 'PT409', message: 'These groups have 2 group notes.' }
    const refused = await call('POST', '/api/groups/reset', ADMIN.id, RESET)
    assert.equal(refused.status, 409)
    assert.deepEqual(await refused.json(), { detail: rpcError.message })
  })

  it('generate needs a whole, positive count, or none at all', async () => {
    for (const groups of [0, -1, 2.5, '4']) {
      assert.equal((await call('POST', '/api/groups/generate', ADMIN.id, { ...GENERATE, groups })).status, 422)
    }
    assert.equal(captured.rpcs.length, 0)

    // A tab from before the count existed still sends a size.
    const { groups: _, ...old } = GENERATE
    assert.equal((await call('POST', '/api/groups/generate', ADMIN.id, { ...old, size: 5 })).status, 200)
    assert.equal(captured.rpcs[0].body.p_groups, null)
  })

  it('remove drops one applicant into the no-show pool, with the stage and the actor', async () => {
    const res = await call('POST', '/api/groups/remove', ADMIN.id, REMOVE)
    assert.equal(res.status, 200)
    assert.deepEqual(captured.rpcs, [{
      name: 'remove_pnm_group_member_for_actor',
      body: { p_application: APP_ID, p_stage: 'coffee_chat', p_actor: ADMIN.id },
    }])
    assert.deepEqual(await res.json(), RESULTS.remove_pnm_group_member_for_actor)
  })

  it('clearing the no-shows is ONE rpc, however many applicants it removes', async () => {
    const res = await call('POST', '/api/groups/clear-no-shows', ADMIN.id, CLEAR)
    assert.equal(res.status, 200)
    // The Workers free plan allows 50 subrequests; a removal per applicant
    // would blow that on a real round, so the loop stays in the database.
    assert.equal(captured.rpcs.length, 1)
    assert.deepEqual(captured.rpcs[0], {
      name: 'clear_not_checked_in_pnm_members_for_actor',
      body: { p_cycle: CYCLE_ID, p_stage: 'coffee_chat', p_actor: ADMIN.id },
    })
    const body = await res.json() as { removed: number; application_ids: string[] }
    assert.equal(body.removed, 7)
    assert.deepEqual(body.application_ids, [APP_ID, APP_B_ID])
  })

  it('swap passes both applicants and returns both groups\' new pools', async () => {
    const res = await call('POST', '/api/groups/swap', ADMIN.id, SWAP)
    assert.equal(res.status, 200)
    assert.deepEqual(captured.rpcs, [{
      name: 'swap_pnm_group_members_for_actor',
      body: { p_app_a: APP_ID, p_app_b: APP_B_ID, p_stage: 'coffee_chat', p_actor: ADMIN.id },
    }])
    assert.deepEqual(await res.json(), RESULTS.swap_pnm_group_members_for_actor)
  })

  it('the actor is always the caller — a spoofed actor in the body is ignored', async () => {
    await call('POST', '/api/groups/swap', ADMIN.id, { ...SWAP, p_actor: MEMBER.id, actor_id: MEMBER.id })
    assert.equal(captured.rpcs[0].body.p_actor, ADMIN.id)
  })

  it('a stage outside coffee_chat/group_showcase is rejected before any rpc', async () => {
    for (const [path, body] of [
      ['remove', { ...REMOVE, stage: 'final_round' }],
      ['clear-no-shows', { ...CLEAR, stage: 'application' }],
      ['swap', { ...SWAP, stage: 'decision' }],
    ] as const) {
      const res = await call('POST', `/api/groups/${path}`, ADMIN.id, body)
      assert.equal(res.status, 422, path)
      // A schema rejection and a database refusal are both 422; only the schema
      // one carries zod's issues array, so assert the shape as well as the code.
      const { detail } = await res.json() as { detail: unknown }
      assert.ok(Array.isArray(detail), path)
    }
    assert.equal(captured.rpcs.length, 0)
  })

  it('the no-show sweep\'s own refusal reaches the admin as 422 with its message', async () => {
    rpcError = { code: 'P0001', message: 'no one has been checked in for this round yet' }
    const res = await call('POST', '/api/groups/clear-no-shows', ADMIN.id, CLEAR)
    assert.equal(res.status, 422)
    assert.deepEqual(await res.json(), { detail: 'no one has been checked in for this round yet' })
  })

  it('the functions\' own refusals (P0001) reach the admin as 422 with their message', async () => {
    rpcError = { code: 'P0001', message: 'Group 3 is full (12 applicants)' }
    const res = await call('POST', '/api/groups/move', ADMIN.id, MOVE)
    assert.equal(res.status, 422)
    assert.deepEqual(await res.json(), { detail: 'Group 3 is full (12 applicants)' })
  })

  it('any other database error is a generic 500 that leaks nothing', async () => {
    rpcError = { code: '23505', message: 'duplicate key value violates unique constraint "pnm_group_members_stage_application_id_key"' }
    const res = await call('POST', '/api/groups/move', ADMIN.id, MOVE)
    assert.equal(res.status, 500)
    assert.deepEqual(await res.json(), { detail: 'Internal Server Error' })
  })

  it('a hand-made group is admin only, and one rpc with the caller as the actor', async () => {
    assert.equal((await call('POST', '/api/groups', MEMBER.id, HAND_MADE)).status, 403)
    assert.equal(captured.rpcs.length, 0)

    const res = await call('POST', '/api/groups', ADMIN.id, { ...HAND_MADE, p_actor: MEMBER.id })
    assert.equal(res.status, 201)
    assert.deepEqual(captured.rpcs, [{
      name: 'create_pnm_group_for_actor',
      body: {
        p_cycle: CYCLE_ID, p_stage: 'group_showcase', p_applications: [APP_ID, APP_B_ID], p_actor: ADMIN.id,
      },
    }])
    assert.deepEqual(await res.json(), RESULTS.create_pnm_group_for_actor)
  })

  it('a hand-made group is for 1 to 12 people in an in-person round', async () => {
    for (const bad of [
      { stage: 'final_round' },
      { application_ids: [] },
      { application_ids: Array.from({ length: 13 }, () => crypto.randomUUID()) },
    ]) {
      const res = await call('POST', '/api/groups', ADMIN.id, { ...HAND_MADE, ...bad })
      assert.equal(res.status, 422, JSON.stringify(bad))
    }
    assert.equal(captured.rpcs.length, 0)
  })

  it('a make-up group is one rpc, with the caller as the actor', async () => {
    const res = await call('POST', '/api/groups/makeup', ADMIN.id, { ...MAKEUP, p_actor: MEMBER.id })
    assert.equal(res.status, 201)
    assert.deepEqual(captured.rpcs, [{
      name: 'create_makeup_pnm_group_for_actor',
      body: {
        p_cycle: CYCLE_ID, p_stage: 'coffee_chat', p_applications: [APP_ID, APP_B_ID],
        p_scheduled_at: MAKEUP.scheduled_at, p_location: 'Kerckhoff', p_actor: ADMIN.id,
      },
    }])
    assert.deepEqual(await res.json(), RESULTS.create_makeup_pnm_group_for_actor)
  })

  it('make-ups are coffee chat only, for 1 to 12 people', async () => {
    for (const bad of [
      { stage: 'group_showcase' },
      { application_ids: [] },
      { application_ids: Array.from({ length: 13 }, () => crypto.randomUUID()) },
      { scheduled_at: 'tomorrow' },
    ]) {
      const res = await call('POST', '/api/groups/makeup', ADMIN.id, { ...MAKEUP, ...bad })
      assert.equal(res.status, 422, JSON.stringify(bad))
    }
    assert.equal(captured.rpcs.length, 0)
  })

  it('changing a make-up or deleting a group is admin only', async () => {
    assert.equal((await call('PATCH', `/api/groups/makeup/${GROUP_ID}`, MEMBER.id, DETAILS)).status, 403)
    assert.equal((await call('DELETE', `/api/groups/${GROUP_ID}`, MEMBER.id)).status, 403)
    assert.equal(captured.writes.length, 0)
    assert.equal(captured.rpcs.length, 0)
  })

  it('a make-up edit writes only its time and place, and only to a make-up group', async () => {
    groupRows = [{ id: GROUP_ID }]
    const res = await call('PATCH', `/api/groups/makeup/${GROUP_ID}`, ADMIN.id, { ...DETAILS, capacity: 99 })
    assert.equal(res.status, 204)
    assert.deepEqual(captured.writes[0].body, { scheduled_at: null, location: null })
    assert.equal(eqFilter(captured.writes[0].url, 'id'), GROUP_ID)
    assert.equal(eqFilter(captured.writes[0].url, 'is_makeup'), 'true')

    groupRows = []
    assert.equal((await call('PATCH', `/api/groups/makeup/${GROUP_ID}`, ADMIN.id, DETAILS)).status, 404)
  })

  it('deleting a group is one rpc; its refusal and a missing group are told apart', async () => {
    const path = `/api/groups/${GROUP_ID}`
    assert.equal((await call('DELETE', path, ADMIN.id)).status, 204)
    assert.deepEqual(captured.rpcs, [{
      name: 'delete_pnm_group_for_actor', body: { p_group: GROUP_ID, p_actor: ADMIN.id, p_delete_notes: false },
    }])

    await call('DELETE', `${path}?delete_notes=true`, ADMIN.id)
    assert.equal(captured.rpcs[1].body.p_delete_notes, true)

    deleteResult = false
    assert.equal((await call('DELETE', path, ADMIN.id)).status, 404)

    rpcError = { code: 'P0001', message: 'move everyone out of this group before deleting it' }
    const refused = await call('DELETE', path, ADMIN.id)
    assert.equal(refused.status, 422)
    assert.deepEqual(await refused.json(), { detail: rpcError.message })
  })

  it('the make-up list is staff only and flattens to application ids', async () => {
    const path = `/api/groups/makeup?cycle_id=${CYCLE_ID}&stage=coffee_chat`
    assert.equal((await call('GET', path, APPLICANT.id)).status, 403)
    groupRows = [
      { people: [{ application_id: APP_ID }] },
    ]
    // Signed up for a make-up session: one of them already in its group.
    makeupSessions = [{ people: [{ application_id: APP_ID }, { application_id: APP_B_ID }] }]
    const res = await call('GET', path, MEMBER.id)
    assert.deepEqual(await res.json(), [APP_ID, APP_B_ID])
  })

  it('a rejection does not show in a member’s groups, and their own application is marked', async () => {
    const person = (id: string, status: string, applicant_id: string | null = null) => ({
      applications: { id, status, applicant_id, full_name: status, documents: [] },
    })
    groupRows = [{
      id: GROUP_ID,
      stage: 'coffee_chat',
      label: 'G1',
      pool: 'freshman',
      pnm_group_members: [person('a', 'in_progress', MEMBER.id), person('b', 'rejected'), person('c', 'withdrawn')],
      pnm_group_hosts: [],
    }]
    const seen = async (who: string) => {
      const res = await call('GET', `/api/groups?cycle_id=${CYCLE_ID}&stage=coffee_chat`, who)
      assert.equal(res.status, 200)
      return ((await res.json()) as any[])[0].members
    }
    const forMember = await seen(MEMBER.id)
    assert.deepEqual(forMember.map((m: any) => [m.application_id, m.is_you ?? false]), [['a', true], ['b', false]])
    assert.ok(forMember.every((m: any) => !('status' in m) || m.status !== 'rejected'), 'the status must not give it away')
    assert.deepEqual((await seen(ADMIN.id)).map((m: any) => m.application_id), ['a'])
  })

  it('every database call uses the service key', async () => {
    await call('POST', '/api/groups/claim', MEMBER.id, CLAIM)
    for (const h of captured.headers) assert.equal(h.get('apikey'), SERVICE_KEY)
  })
})
