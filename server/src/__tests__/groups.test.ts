import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { SERVICE_KEY, answerUsers, call, pgrst, pgrstError, user } from './support/worker'

const ADMIN = user('admin')
const MEMBER = user('member')
const INACTIVE_MEMBER = user('member', false)
const APPLICANT = user('applicant')
const USERS = [ADMIN, MEMBER, INACTIVE_MEMBER, APPLICANT]

const CYCLE_ID = crypto.randomUUID()
const GROUP_ID = crypto.randomUUID()
const APP_ID = crypto.randomUUID()

interface Captured {
  rpcs: { name: string; body: any }[]
  headers: Headers[]
}
let captured: Captured
let rpcError: { code: string; message: string } | null

const RESULTS: Record<string, unknown> = {
  generate_pnm_groups: { groups_created: 4, applicants_assigned: 19 },
  claim_pnm_group_for_actor: { group_id: GROUP_ID, stage: 'coffee_chat', assignments_created: 5 },
  reset_pnm_groups: { groups_removed: 4 },
  move_pnm_group_member_for_actor: {
    moved: true, from_group_id: 'g-old', to_group_id: GROUP_ID, to_group_pool: 'freshman',
    assignments_removed: 1, assignments_created: 2,
  },
}

const realFetch = globalThis.fetch

function installStub() {
  captured = { rpcs: [], headers: [] }
  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    captured.headers.push(new Headers(init?.headers))

    if (url.includes('/rest/v1/users')) return answerUsers(url, init, USERS)

    const rpc = url.match(/\/rest\/v1\/rpc\/([a-z_]+)/)
    if (rpc) {
      captured.rpcs.push({ name: rpc[1], body: JSON.parse(init!.body as string) })
      if (rpcError) return pgrstError(400, rpcError)
      return new Response(JSON.stringify(RESULTS[rpc[1]] ?? null), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return pgrst(init, null)
  }) as typeof fetch
}

const GENERATE = { cycle_id: CYCLE_ID, stage: 'coffee_chat', size: 5 }
const CLAIM = { group_id: GROUP_ID }
const RESET = { cycle_id: CYCLE_ID, stage: 'coffee_chat' }
const MOVE = { application_id: APP_ID, to_group_id: GROUP_ID }

describe('groups', () => {
  beforeEach(() => {
    clearActorCache()
    rpcError = null
    installStub()
  })

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('401 without a token', async () => {
    assert.equal((await call('POST', '/api/groups/claim', null, CLAIM)).status, 401)
  })

  it('generate, reset and move are admin only — a member gets 403 and nothing is called', async () => {
    for (const [path, body] of [['generate', GENERATE], ['reset', RESET], ['move', MOVE]] as const) {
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
    assert.deepEqual(captured.rpcs.map((r) => r.name), ['generate_pnm_groups', 'reset_pnm_groups'])
    assert.deepEqual(captured.rpcs[0].body, { p_cycle: CYCLE_ID, p_stage: 'coffee_chat', p_size: 5 })
  })

  it('the functions\' own refusals (P0001) reach the admin as 422 with their message', async () => {
    rpcError = { code: 'P0001', message: 'Group 3 is full (5 of 5 seats taken)' }
    const res = await call('POST', '/api/groups/move', ADMIN.id, MOVE)
    assert.equal(res.status, 422)
    assert.deepEqual(await res.json(), { detail: 'Group 3 is full (5 of 5 seats taken)' })
  })

  it('any other database error is a generic 500 that leaks nothing', async () => {
    rpcError = { code: '23505', message: 'duplicate key value violates unique constraint "pnm_group_members_stage_application_id_key"' }
    const res = await call('POST', '/api/groups/move', ADMIN.id, MOVE)
    assert.equal(res.status, 500)
    assert.deepEqual(await res.json(), { detail: 'Internal Server Error' })
  })

  it('every database call uses the service key', async () => {
    await call('POST', '/api/groups/claim', MEMBER.id, CLAIM)
    for (const h of captured.headers) assert.equal(h.get('apikey'), SERVICE_KEY)
  })
})
