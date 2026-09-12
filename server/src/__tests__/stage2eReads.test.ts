import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { SERVICE_KEY, answerUsers, call, user } from './support/worker'

// Stage 2e: the remaining screens' reads and admin functions, each behind the
// same line its policy or function guard drew.

const ADMIN = user('admin')
const MEMBER = user('member')
const APPLICANT = user('applicant')
const USERS = [ADMIN, MEMBER, APPLICANT]
const CYCLE_ID = crypto.randomUUID()

let rpcs: { name: string; body: any }[]
let reads: URL[]
let headers: Headers[]

const realFetch = globalThis.fetch

function installStub() {
  rpcs = []
  reads = []
  headers = []
  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    headers.push(new Headers(init?.headers))
    if (url.includes('/rest/v1/users')) return answerUsers(url, init, USERS)
    const rpc = url.match(/\/rest\/v1\/rpc\/([a-z_]+)/)
    if (rpc) {
      rpcs.push({ name: rpc[1], body: JSON.parse(init!.body as string) })
      if (rpc[1] === 'rotate_cycle_webhook_secret') return Response.json({ webhook_secret: 'new' })
      return Response.json(rpc[1] === 'update_cycle_field_config' ? null : [])
    }
    reads.push(new URL(url))
    return Response.json([])
  }) as typeof fetch
}

type Route = [method: string, path: string, body?: unknown]

const STAFF: Route[] = [
  ['GET', `/api/referrals?cycle_id=${CYCLE_ID}`],
  ['GET', `/api/attendance?cycle_id=${CYCLE_ID}&stage=coffee_chat`],
]

const ADMIN_ONLY: Route[] = [
  ['PUT', `/api/cycles/${CYCLE_ID}/questions`, { questions: [{ prompt: 'Why?' }] }],
  ['PUT', `/api/cycles/${CYCLE_ID}/field-config`, { config: { phone: { required: true } } }],
  ['GET', `/api/webhooks/secret?cycle_id=${CYCLE_ID}`],
  ['GET', '/api/webhooks/secret'],
  ['POST', '/api/webhooks/secret/rotate', { cycle_id: CYCLE_ID }],
  ['GET', `/api/applications/existing?cycle_id=${CYCLE_ID}`],
]

describe('stage 2e reads and admin functions', () => {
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
})
