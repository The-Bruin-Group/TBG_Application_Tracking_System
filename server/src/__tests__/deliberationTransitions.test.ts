import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { SERVICE_KEY, answerUsers, call, pgrst, pgrstError, user } from './support/worker'

const ADMIN = user('admin')
const INACTIVE_ADMIN = user('admin', false)
const MEMBER = user('member')
const USERS = [ADMIN, INACTIVE_ADMIN, MEMBER]

const APP_1 = crypto.randomUUID()
const APP_2 = crypto.randomUUID()

interface Captured {
  rpcs: { name: string; body: any }[]
  headers: Headers[]
}
let captured: Captured
let rpcError: { code: string; message: string } | null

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
      return new Response(JSON.stringify(rpc[1].startsWith('reset') ? true : 2), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return pgrst(init, null)
  }) as typeof fetch
}

const SEEN = { [APP_1]: { stage: 'application', status: 'in_progress' } }
const P_SEEN = { [APP_1]: 'application/in_progress' }
const ADVANCE = { app_ids: [APP_1, APP_2], target_stage: 'coffee_chat', from_stage: 'application', seen: SEEN }
const STATUS = { app_ids: [APP_1], status: 'rejected', round: 'application', note: 'Did not advance', seen: SEEN }
const RESET = { app_id: APP_1, stage: 'coffee_chat', seen: SEEN }

describe('deliberation transitions', () => {
  beforeEach(() => {
    clearActorCache()
    rpcError = null
    installStub()
  })

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('401 without a token', async () => {
    assert.equal((await call('POST', '/api/deliberation/advance', null, ADVANCE)).status, 401)
  })

  it('members and deactivated admins get 403 and nothing is called', async () => {
    for (const who of [MEMBER, INACTIVE_ADMIN]) {
      for (const [path, body] of [['advance', ADVANCE], ['status', STATUS], ['reset', RESET]] as const) {
        const res = await call('POST', `/api/deliberation/${path}`, who.id, body)
        assert.equal(res.status, 403, `${path}`)
        assert.deepEqual(await res.json(), { detail: 'admin only' })
      }
    }
    assert.equal(captured.rpcs.length, 0)
  })

  it('advance records the admin as the actor', async () => {
    const res = await call('POST', '/api/deliberation/advance', ADMIN.id, ADVANCE)
    assert.deepEqual(await res.json(), { success: true, changed: 2 })
    assert.deepEqual(captured.rpcs, [{
      name: 'batch_advance_candidates_for_actor',
      body: { p_app_ids: [APP_1, APP_2], p_target_stage: 'coffee_chat', p_actor: ADMIN.id, p_from_stage: 'application', p_seen: P_SEEN },
    }])
  })

  it('status records the admin as the actor and passes the note', async () => {
    await call('POST', '/api/deliberation/status', ADMIN.id, STATUS)
    assert.deepEqual(captured.rpcs, [{
      name: 'batch_set_candidate_status_for_actor',
      body: { p_app_ids: [APP_1], p_status: 'rejected', p_note: 'Did not advance', p_actor: ADMIN.id, p_seen: P_SEEN, p_round: 'application' },
    }])
  })

  it('reset records the admin as the actor', async () => {
    await call('POST', '/api/deliberation/reset', ADMIN.id, RESET)
    assert.deepEqual(captured.rpcs, [{
      name: 'reset_candidate_stage_status_for_actor',
      body: { p_app_id: APP_1, p_stage: 'coffee_chat', p_actor: ADMIN.id, p_restore_withdrawn: false, p_seen: P_SEEN },
    }])
  })

  it('an advance that does not say which round it is from is refused, and calls nothing', async () => {
    const { from_stage: _, ...unscoped } = ADVANCE
    assert.equal((await call('POST', '/api/deliberation/advance', ADMIN.id, unscoped)).status, 422)
    assert.deepEqual(captured.rpcs, [])
  })

  it('a decision that does not say what the page showed is refused, and calls nothing', async () => {
    for (const [path, body] of [['advance', ADVANCE], ['status', STATUS], ['reset', RESET]] as const) {
      const { seen: _, ...blind } = body
      assert.equal((await call('POST', `/api/deliberation/${path}`, ADMIN.id, blind)).status, 422, path)
    }
    assert.deepEqual(captured.rpcs, [])
  })

  it('resetting a withdrawn candidate is a 409 until restore_withdrawn is sent', async () => {
    rpcError = { code: 'PT409', message: 'This candidate has withdrawn.' }
    const refused = await call('POST', '/api/deliberation/reset', ADMIN.id, RESET)
    assert.equal(refused.status, 409)
    assert.deepEqual(await refused.json(), { detail: 'This candidate has withdrawn.' })

    rpcError = null
    assert.equal((await call('POST', '/api/deliberation/reset', ADMIN.id, { ...RESET, restore_withdrawn: true })).status, 200)
    assert.equal(captured.rpcs.at(-1)!.body.p_restore_withdrawn, true)
  })

  it('a P0001 refusal reaches the admin as 422; anything else is a generic 500', async () => {
    rpcError = { code: 'P0001', message: 'some candidates are not in that round' }
    const refused = await call('POST', '/api/deliberation/advance', ADMIN.id, ADVANCE)
    assert.equal(refused.status, 422)
    assert.deepEqual(await refused.json(), { detail: 'some candidates are not in that round' })

    rpcError = { code: '23514', message: 'new row violates check constraint "applications_cohort_stage_ck"' }
    const broken = await call('POST', '/api/deliberation/advance', ADMIN.id, ADVANCE)
    assert.equal(broken.status, 500)
    assert.deepEqual(await broken.json(), { detail: 'Internal Server Error' })
  })

  it('refuses a status that is not a decision, and calls nothing', async () => {
    // Every status the column can hold that a decision may not set. Each has
    // its own writer: /advance and /reset write in_progress, the candidate's
    // own withdrawal writes withdrawn, and 'advanced' has no writer at all.
    for (const status of ['in_progress', 'withdrawn', 'advanced'] as const) {
      const res = await call('POST', '/api/deliberation/status', ADMIN.id, { ...STATUS, status })
      assert.equal(res.status, 422, status)
      // Pin the refusal to the status field. A 422 raised by anything else —
      // a malformed id, a missing key — would satisfy a bare status-code
      // check while leaving this hole wide open.
      const { detail } = (await res.json()) as { detail: { path: (string | number)[] }[] }
      assert.ok(detail.some((issue) => issue.path.includes('status')), status)
    }
    // The assertion that earns the test: a refusal that still reached the RPC
    // would have written the row whatever the caller was told.
    assert.equal(captured.rpcs.length, 0)
  })

  it('every database call uses the service key', async () => {
    await call('POST', '/api/deliberation/status', ADMIN.id, STATUS)
    for (const h of captured.headers) assert.equal(h.get('apikey'), SERVICE_KEY)
  })
})
