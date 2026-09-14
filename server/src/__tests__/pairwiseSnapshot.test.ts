import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { SERVICE_KEY, answerUsers, call, user } from './support/worker'

// The admin pairwise tools' snapshot is streamed from pairwise_admin_snapshot
// straight to the browser. Parsing a multi-megabyte snapshot would blow the
// free plan's 10 ms CPU budget, so the Worker must not touch the body.

const ADMIN = user('admin')
const MEMBER = user('member')
const USERS = [ADMIN, MEMBER]
const CYCLE_ID = crypto.randomUUID()

// Deliberately odd spacing: JSON.parse + JSON.stringify would normalize it, so
// an identical body proves the Worker passed the bytes through.
const DB_BODY = '{"comparisons" : {"columns":["id"],"rows":[ ]}, "applications":{"columns":["id"],"rows":[["a1"]]} ,"reviewers":{"columns":[],"rows":[]}}'

let rpcCalls: { url: string; body: any; headers: Headers }[]
let rpcStatus: number

const realFetch = globalThis.fetch

function installStub() {
  rpcCalls = []
  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    if (url.includes('/rest/v1/users')) return answerUsers(url, init, USERS)
    if (url.endsWith('/rest/v1/rpc/pairwise_admin_snapshot')) {
      rpcCalls.push({ url, body: JSON.parse(init!.body as string), headers: new Headers(init?.headers) })
      if (rpcStatus !== 200) return new Response('{"message":"boom"}', { status: rpcStatus })
      return new Response(DB_BODY, { status: 200, headers: { 'content-type': 'application/json' } })
    }
    throw new Error(`unexpected fetch in test: ${url}`)
  }) as typeof fetch
}

describe('GET /api/pairwise/snapshot', () => {
  beforeEach(() => {
    clearActorCache()
    rpcStatus = 200
    installStub()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('401 without a token; 403 for a member, with no database call', async () => {
    assert.equal((await call('GET', `/api/pairwise/snapshot?cycle_id=${CYCLE_ID}`, null)).status, 401)
    assert.equal((await call('GET', `/api/pairwise/snapshot?cycle_id=${CYCLE_ID}`, MEMBER.id)).status, 403)
    assert.deepEqual(rpcCalls, [])
  })

  it('422 without a valid cycle id', async () => {
    assert.equal((await call('GET', '/api/pairwise/snapshot?cycle_id=nope', ADMIN.id)).status, 422)
  })

  it('an admin gets the database\'s body byte for byte, as JSON', async () => {
    const res = await call('GET', `/api/pairwise/snapshot?cycle_id=${CYCLE_ID}`, ADMIN.id)
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type') ?? '', /application\/json/)
    assert.equal(await res.text(), DB_BODY)
    assert.deepEqual(rpcCalls[0].body, { p_cycle: CYCLE_ID })
    assert.equal(rpcCalls[0].headers.get('apikey'), SERVICE_KEY)
    assert.equal(rpcCalls[0].headers.get('authorization'), `Bearer ${SERVICE_KEY}`)
  })

  it('a database failure is a generic 500', async () => {
    rpcStatus = 400
    const res = await call('GET', `/api/pairwise/snapshot?cycle_id=${CYCLE_ID}`, ADMIN.id)
    assert.equal(res.status, 500)
    assert.deepEqual(await res.json(), { detail: 'Internal Server Error' })
  })
})
