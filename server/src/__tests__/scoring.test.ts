import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { SERVICE_KEY, answerUsers, call, user } from './support/worker'

// Stage 2c: scoring reads. Staff only, as each function's is_staff() guard and
// the views' `where is_staff()` were; the rubric is readable by anyone signed in.

const ADMIN = user('admin')
const MEMBER = user('member')
const INACTIVE_MEMBER = user('member', false)
const APPLICANT = user('applicant')
const USERS = [ADMIN, MEMBER, INACTIVE_MEMBER, APPLICANT]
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
      return Response.json([{ from: rpc[1] }])
    }
    reads.push(new URL(url))
    return Response.json([{ from: new URL(url).pathname }])
  }) as typeof fetch
}

const STAFF_ROUTES: [string, string | null, Record<string, unknown> | null][] = [
  [`/api/scoring/application-scores?cycle_id=${CYCLE_ID}&stage=coffee_chat`, null, null],
  [`/api/scoring/rankings?cycle_id=${CYCLE_ID}&pool=freshman`, 'application_rankings', { p_cycle: CYCLE_ID, p_pool: 'freshman' }],
  [`/api/scoring/rankings?cycle_id=${CYCLE_ID}`, 'application_rankings', { p_cycle: CYCLE_ID, p_pool: null }],
  [`/api/scoring/pairwise-progress?cycle_id=${CYCLE_ID}`, 'pairwise_reviewer_progress', { p_cycle: CYCLE_ID, p_pool: null }],
  [`/api/scoring/adjusted?cycle_id=${CYCLE_ID}&stage=coffee_chat`, 'application_scores_adjusted', { p_cycle: CYCLE_ID, p_stage: 'coffee_chat' }],
  [`/api/scoring/notes?cycle_id=${CYCLE_ID}&stage=coffee_chat`, 'round_review_notes', { p_cycle: CYCLE_ID, p_stage: 'coffee_chat' }],
]

describe('/api/scoring', () => {
  beforeEach(() => {
    clearActorCache()
    installStub()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('members get no averages or notes from other graders, and nothing is read for them', async () => {
    const stub = globalThis.fetch
    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.url
      if (url.includes('/rest/v1/users')) return stub(input, init)
      if (url.includes('/rest/v1/applications')) return Response.json([{ id: 'own' }])
      return Response.json([{ application_id: 'own' }, { application_id: 'other' }])
    }) as typeof fetch
    const seen = async (path: string, id: string) =>
      ((await (await call('GET', path, id)).json()) as { application_id: string }[]).map((r) => r.application_id)
    for (const [path, rpc] of STAFF_ROUTES) {
      if (rpc === 'pairwise_reviewer_progress') continue
      // The resume round's strength they do see, but never their own.
      assert.deepEqual(await seen(path, MEMBER.id), rpc === 'application_rankings' ? ['other'] : [], path)
      assert.deepEqual(await seen(path, ADMIN.id), ['own', 'other'], path)
    }
  })

  it('every scoring read is 403 for applicants and deactivated staff, and reads nothing', async () => {
    for (const who of [APPLICANT, INACTIVE_MEMBER]) {
      for (const [path] of STAFF_ROUTES) {
        assert.equal((await call('GET', path, who.id)).status, 403, `${who.role} ${path}`)
      }
    }
    assert.deepEqual(rpcs, [])
    assert.deepEqual(reads, [])
  })

  it('an admin reaches each one, with the arguments passed through', async () => {
    for (const [path, fn, args] of STAFF_ROUTES) {
      rpcs = []
      const res = await call('GET', path, ADMIN.id)
      assert.equal(res.status, 200, path)
      if (fn) assert.deepEqual(rpcs, [{ name: fn, body: args }], path)
    }
    const scores = reads.find((u) => u.pathname.endsWith('/application_scores'))!
    assert.equal(scores.searchParams.get('cycle_id'), `eq.${CYCLE_ID}`)
    assert.equal(scores.searchParams.get('stage'), 'eq.coffee_chat')
  })

  it('422 for a missing cycle or an unknown stage or pool', async () => {
    for (const path of [
      '/api/scoring/pairwise-progress',
      `/api/scoring/adjusted?cycle_id=${CYCLE_ID}`,
      `/api/scoring/notes?cycle_id=${CYCLE_ID}&stage=lunch`,
      `/api/scoring/rankings?cycle_id=${CYCLE_ID}&pool=everyone`,
    ]) {
      assert.equal((await call('GET', path, MEMBER.id)).status, 422, path)
    }
  })

  it('the rubric (categories and bands) is for staff only', async () => {
    for (const path of [`/api/cycles/${CYCLE_ID}/categories?stage=coffee_chat`, `/api/cycles/${CYCLE_ID}/rubric-bands`]) {
      assert.equal((await call('GET', path, MEMBER.id)).status, 200, path)
      assert.equal((await call('GET', path, APPLICANT.id)).status, 403, path)
      assert.equal((await call('GET', path, null)).status, 401, path)
    }
  })

  it('every database call uses the service key', async () => {
    await call('GET', STAFF_ROUTES[1][0], MEMBER.id)
    for (const h of headers) assert.equal(h.get('apikey'), SERVICE_KEY)
  })
})
