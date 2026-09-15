import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { SERVICE_KEY, answerUsers, call, user } from './support/worker'

// The access matrix: every staff read and admin-only function, called as each
// role, so a route that loses its guard shows up here even if its own suite
// only exercises the happy path.

const ADMIN = user('admin')
const MEMBER = user('member')
const APPLICANT = user('applicant')
const USERS = [ADMIN, MEMBER, APPLICANT]
const CYCLE_ID = crypto.randomUUID()

let rpcs: { name: string; body: any }[]
let reads: URL[]
let writes: { url: URL; method: string; body: any }[]
let headers: Headers[]
const APP_ID = crypto.randomUUID()

const realFetch = globalThis.fetch

function installStub() {
  rpcs = []
  reads = []
  writes = []
  headers = []
  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    headers.push(new Headers(init?.headers))
    const isRead = (init?.method || 'GET').toUpperCase() === 'GET'
    // The actor lookup is a read; a name update is a write to the same table.
    if (url.includes('/rest/v1/users') && isRead && new URL(url).searchParams.get('select') === 'id,role,is_active') {
      return answerUsers(url, init, USERS)
    }
    const rpc = url.match(/\/rest\/v1\/rpc\/([a-z_]+)/)
    if (rpc) {
      rpcs.push({ name: rpc[1], body: JSON.parse(init!.body as string) })
      if (rpc[1] === 'rotate_cycle_webhook_secret') return Response.json({ webhook_secret: 'new' })
      return Response.json(rpc[1] === 'update_cycle_field_config' ? null : [])
    }
    const u = new URL(url)
    const method = (init?.method || 'GET').toUpperCase()
    if (method !== 'GET') {
      writes.push({ url: u, method, body: JSON.parse(init!.body as string) })
      return Response.json([{ id: 'u1' }])
    }
    reads.push(u)
    if (u.pathname.endsWith('/applications') && u.searchParams.get('id') === `eq.${APP_ID}`) {
      return Response.json([{ id: APP_ID, applicant_id: APPLICANT.id }])
    }
    return Response.json([])
  }) as typeof fetch
}

type Route = [method: string, path: string, body?: unknown]

const STAFF: Route[] = [
  ['GET', `/api/referrals?cycle_id=${CYCLE_ID}`],
  ['GET', `/api/attendance?cycle_id=${CYCLE_ID}&stage=coffee_chat`],
  ['GET', `/api/applications?cycle_id=${CYCLE_ID}`],
  ['GET', `/api/applications/${APP_ID}/reviews`],
  ['GET', `/api/groups?cycle_id=${CYCLE_ID}&stage=coffee_chat`],
  ['GET', `/api/groups/groupable?cycle_id=${CYCLE_ID}&stage=coffee_chat`],
  ['GET', `/api/team/members?cycle_id=${CYCLE_ID}&stage=application`],
  ['GET', '/api/team/staff'],
]

const ADMIN_ONLY: Route[] = [
  ['PUT', `/api/cycles/${CYCLE_ID}/questions`, { questions: [{ prompt: 'Why?' }] }],
  ['PUT', `/api/cycles/${CYCLE_ID}/field-config`, { config: { phone: { required: true } } }],
  ['GET', `/api/webhooks/secret?cycle_id=${CYCLE_ID}`],
  ['GET', '/api/webhooks/secret'],
  ['POST', '/api/webhooks/secret/rotate', { cycle_id: CYCLE_ID }],
  ['GET', `/api/applications/existing?cycle_id=${CYCLE_ID}`],
  ['GET', '/api/team/allowlist'],
  ['PATCH', `/api/team/users/${crypto.randomUUID()}/name`, { first_name: 'Jo', last_name: 'Bruin' }],
]

describe('route access by role', () => {
  beforeEach(() => {
    clearActorCache()
    installStub()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('staff reads: 401 anonymous, 403 applicant, 200 member — and nothing read for the refused', async () => {
    for (const [method, path] of STAFF) {
      assert.equal((await call(method, path, null)).status, 401, path)
      assert.equal((await call(method, path, APPLICANT.id)).status, 403, path)
    }
    assert.deepEqual(reads, [])
    for (const [method, path] of STAFF) assert.equal((await call(method, path, MEMBER.id)).status, 200, path)
  })

  it('admin functions: 403 for members and applicants with no call made; 2xx for an admin', async () => {
    for (const who of [MEMBER, APPLICANT]) {
      for (const [method, path, body] of ADMIN_ONLY) {
        assert.equal((await call(method, path, who.id, body)).status, 403, `${who.role} ${method} ${path}`)
      }
    }
    assert.deepEqual(rpcs, [])
    assert.deepEqual(reads, [])
    for (const [method, path, body] of ADMIN_ONLY) {
      const status = (await call(method, path, ADMIN.id, body)).status
      assert.ok(status >= 200 && status < 300, `${method} ${path} → ${status}`)
    }
  })

  it('the admin functions reach the same database functions with the same arguments', async () => {
    await call('PUT', `/api/cycles/${CYCLE_ID}/questions`, ADMIN.id, { questions: [{ prompt: 'Why?' }] })
    await call('GET', '/api/webhooks/secret', ADMIN.id)
    const rotate = await call('POST', '/api/webhooks/secret/rotate', ADMIN.id, { cycle_id: CYCLE_ID })
    assert.deepEqual(await rotate.json(), { webhook_secret: 'new' })
    assert.deepEqual(rpcs, [
      { name: 'save_cycle_questions', body: { p_cycle: CYCLE_ID, p_questions: [{ prompt: 'Why?' }] } },
      { name: 'get_cycle_webhook_secret', body: { p_cycle: null } },
      { name: 'rotate_cycle_webhook_secret', body: { p_cycle: CYCLE_ID } },
    ])
  })

  it('reads are scoped by the query, and every call uses the service key', async () => {
    await call('GET', `/api/attendance?cycle_id=${CYCLE_ID}&stage=coffee_chat`, MEMBER.id)
    const [r] = reads
    assert.ok(r.pathname.endsWith('/round_attendance'))
    assert.equal(r.searchParams.get('cycle_id'), `eq.${CYCLE_ID}`)
    assert.equal(r.searchParams.get('stage'), 'eq.coffee_chat')
    for (const h of headers) assert.equal(h.get('apikey'), SERVICE_KEY)
  })

  it('reviews of an application: every one for an admin, only their own for a member', async () => {
    await call('GET', `/api/applications/${APP_ID}/reviews`, ADMIN.id)
    await call('GET', `/api/applications/${APP_ID}/reviews`, MEMBER.id)
    const [adminRead, memberRead] = reads.filter((u) => u.pathname.endsWith('/reviews'))
    assert.equal(adminRead.searchParams.has('reviewer_id'), false)
    assert.equal(memberRead.searchParams.get('reviewer_id'), `eq.${MEMBER.id}`)
    assert.equal(memberRead.searchParams.get('application_id'), `eq.${APP_ID}`)
  })

  it('written answers: staff and the applicant who wrote them; anyone else 404', async () => {
    assert.equal((await call('GET', `/api/applications/${APP_ID}/responses`, MEMBER.id)).status, 200)
    assert.equal((await call('GET', `/api/applications/${APP_ID}/responses`, APPLICANT.id)).status, 200)
    const stranger = user('applicant')
    USERS.push(stranger)
    assert.equal((await call('GET', `/api/applications/${APP_ID}/responses`, stranger.id)).status, 404)
  })

  it('your own name: staff only, trimmed, only the name columns, a first name required', async () => {
    assert.equal((await call('PATCH', '/api/me/name', APPLICANT.id, { first_name: 'A' })).status, 403)
    assert.equal((await call('PATCH', '/api/me/name', MEMBER.id, { first_name: '   ', last_name: 'X' })).status, 422)
    assert.equal((await call('PATCH', '/api/me/name', MEMBER.id, { first_name: 'x'.repeat(101) })).status, 422)
    assert.equal(writes.length, 0)
    const res = await call('PATCH', '/api/me/name', MEMBER.id, { first_name: '  Jo ', last_name: ' Bruin ', role: 'admin' })
    assert.equal(res.status, 204)
    assert.equal(writes.length, 1)
    assert.deepEqual(writes[0].body, { first_name: 'Jo', last_name: 'Bruin' })
    assert.equal(writes[0].url.searchParams.get('id'), `eq.${MEMBER.id}`)
  })

  it('the team roster reads pairwise progress in the resume round, and no progress after', async () => {
    await call('GET', `/api/team/members?cycle_id=${CYCLE_ID}&stage=application`, MEMBER.id)
    for (const stage of ['coffee_chat', 'group_showcase', 'final_round', 'decision']) {
      const res = await call('GET', `/api/team/members?cycle_id=${CYCLE_ID}&stage=${stage}`, MEMBER.id)
      assert.equal(res.status, 200, stage)
    }
    // reviewer_progress() was dropped in 20260915000200; nothing may call it.
    assert.deepEqual(rpcs, [{ name: 'pairwise_reviewer_progress', body: { p_cycle: CYCLE_ID, p_pool: null } }])
  })
})
