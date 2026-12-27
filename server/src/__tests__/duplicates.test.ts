import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { app } from '../index'
import { clearActorCache } from '../authz/actor'
import { findDuplicatePairs, type DuplicateCandidate } from '../lib/duplicates'
import { ENV, answerUsers, makeToken, pgrst, user } from './support/worker'

/** #178: warning admins that one person may have applied twice. */

const person = (id: string, over: Partial<DuplicateCandidate> = {}): DuplicateCandidate => ({
  id,
  first_name: `First${id}`,
  last_name: `Last${id}`,
  phone: null,
  email: `${id}@example.com`,
  account_email: null,
  ...over,
})
const match = (a: Partial<DuplicateCandidate>, b: Partial<DuplicateCandidate>) =>
  findDuplicatePairs([person('a', a), person('b', b)])[0]?.reasons ?? []

describe('findDuplicatePairs', () => {
  it('treats the two UCLA domains as one username, whatever the capitals', () => {
    assert.deepEqual(match({ email: 'JBruin@ucla.edu' }, { email: 'jbruin@g.ucla.edu' }), ['ucla_username'])
  })

  it('does not extend that to any other domain', () => {
    assert.deepEqual(match({ email: 'jbruin@ucla.edu' }, { email: 'jbruin@gmail.com' }), [])
    assert.deepEqual(match({ email: 'jbruin@ucla.edu' }, { email: 'jbruin@med.ucla.edu' }), [])
    assert.deepEqual(match({ email: 'jbruin@ucla.edu' }, { email: 'jbruin@notucla.edu' }), [])
  })

  it('checks the address they sign in with as well as the one on the form', () => {
    assert.deepEqual(match({ email: 'j@gmail.com', account_email: 'jbruin@g.ucla.edu' }, { email: 'jbruin@ucla.edu' }), ['ucla_username'])
    assert.deepEqual(match({ account_email: 'j@gmail.com' }, { email: 'J@gmail.com' }), ['email'])
  })

  it('compares phone numbers by their digits, and ignores missing or filler ones', () => {
    assert.deepEqual(match({ phone: '+1 (310) 555-0100' }, { phone: '3105550100' }), ['phone'])
    assert.deepEqual(match({ phone: '0000000000' }, { phone: '000-000-0000' }), [])
    assert.deepEqual(match({ phone: '555' }, { phone: '555' }), [])
    assert.deepEqual(match({ phone: '' }, { phone: null }), [])
  })

  it('compares first and last names without capitals, accents or punctuation', () => {
    assert.deepEqual(match({ first_name: 'José', last_name: "O'Neil" }, { first_name: 'jose ', last_name: 'ONeil' }), ['name'])
    assert.deepEqual(match({ first_name: '王', last_name: '小明' }, { first_name: '王', last_name: '小明' }), ['name'])
    assert.deepEqual(match({ first_name: 'Joe', last_name: 'Bruin' }, { first_name: 'Joe', last_name: 'Brown' }), [])
    assert.deepEqual(match({ first_name: 'Joe', last_name: '' }, { first_name: 'Joe', last_name: '' }), [])
  })

  it('lists each pair once with every reason, strongest pair first', () => {
    const pairs = findDuplicatePairs([
      person('d', { first_name: 'Amy', last_name: 'Lee' }),
      person('c', { first_name: 'Amy', last_name: 'Lee' }),
      person('b', { first_name: 'Joe', last_name: 'Bruin', phone: '3105550100', email: 'jb@ucla.edu' }),
      person('a', { first_name: 'Joe', last_name: 'Bruin', phone: '3105550100', email: 'jb@g.ucla.edu' }),
    ])
    assert.deepEqual(pairs, [
      { ids: ['a', 'b'], reasons: ['ucla_username', 'phone', 'name'] },
      { ids: ['c', 'd'], reasons: ['name'] },
    ])
  })

  it('handles a full cycle quickly', () => {
    const many = Array.from({ length: 4000 }, (_, i) => person(String(i), { phone: String(3105550000 + i) }))
    const started = performance.now()
    assert.deepEqual(findDuplicatePairs(many), [])
    assert.ok(performance.now() - started < 1000)
  })
})

const ADMIN = user('admin')
const MEMBER = user('member')
const APPLICANT = user('applicant')
const CYCLE_ID = crypto.randomUUID()
const [A, B] = [crypto.randomUUID(), crypto.randomUUID()].sort()
const realFetch = globalThis.fetch

let apps: Record<string, any>[]
let dismissals: { application_a_id: string; application_b_id: string }[]
let writes: { url: string; body: any }[]
let rpcCount: number

function stub() {
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method || 'GET').toUpperCase()
    if (url.includes('/rest/v1/users')) return answerUsers(url, init, [ADMIN, MEMBER, APPLICANT])
    if (method !== 'GET') {
      writes.push({ url, body: JSON.parse(init!.body as string) })
      return new Response(JSON.stringify(url.includes('/rpc/') ? rpcCount : []), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (url.includes('/rest/v1/duplicate_dismissals')) return pgrst(init, dismissals)
    if (url.includes('/rest/v1/applications')) {
      const params = new URL(url).searchParams
      const ids = params.get('id')
      const live = params.get('status') === 'neq.withdrawn'
      return pgrst(init, apps.filter((x) => (!ids || ids.includes(x.id)) && (!live || x.status !== 'withdrawn')))
    }
    throw new Error(`unexpected request ${method} ${url}`)
  }) as typeof fetch
}

const call = (method: string, path: string, userId: string, body?: unknown) =>
  app.request(
    `/api/applications/duplicates${path}`,
    {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${makeToken(userId)}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    ENV,
  )
const list = async () => (await (await call('GET', `?cycle_id=${CYCLE_ID}`, ADMIN.id)).json()) as any[]

describe('/api/applications/duplicates', () => {
  beforeEach(() => {
    clearActorCache()
    const base = { cycle_id: CYCLE_ID, status: 'in_progress', decision_notified_at: null, phone: null, last_name: 'Bruin' }
    apps = [
      { ...base, id: A, first_name: 'Joe', email: 'jb@ucla.edu', account: { email: 'jb@ucla.edu' } },
      { ...base, id: B, first_name: 'Joseph', email: 'jb@g.ucla.edu', account: null },
    ]
    dismissals = []
    writes = []
    rpcCount = 1
    stub()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('refuses members and applicants, and writes nothing', async () => {
    for (const { id } of [MEMBER, APPLICANT]) {
      assert.equal((await call('GET', `?cycle_id=${CYCLE_ID}`, id)).status, 403)
      assert.equal((await call('POST', '/dismiss', id, { application_ids: [A, B] })).status, 403)
      assert.equal((await call('POST', '/keep', id, { keep_id: A, withdraw_id: B })).status, 403)
    }
    assert.deepEqual(writes, [])
  })

  it('lists a pair with both applications and their account addresses', async () => {
    const pairs = await list()
    assert.equal(pairs.length, 1)
    assert.deepEqual(pairs[0].reasons, ['ucla_username'])
    assert.deepEqual(pairs[0].applications.map((x: any) => [x.id, x.account_email]), [[A, 'jb@ucla.edu'], [B, null]])
    assert.equal('account' in pairs[0].applications[0], false)
  })

  it('leaves out dismissed pairs and withdrawn applications', async () => {
    dismissals = [{ application_a_id: A, application_b_id: B }]
    assert.deepEqual(await list(), [])
    dismissals = []
    apps[1].status = 'withdrawn'
    assert.deepEqual(await list(), [])
  })

  it('records a dismissal the same way round whichever order it is sent in', async () => {
    assert.equal((await call('POST', '/dismiss', ADMIN.id, { application_ids: [B, A] })).status, 204)
    assert.deepEqual(writes.map((w) => w.body), [{ application_a_id: A, application_b_id: B, dismissed_by: ADMIN.id }])
  })

  it('withdraws the other application, attributed to the admin', async () => {
    assert.equal((await call('POST', '/keep', ADMIN.id, { keep_id: B, withdraw_id: A })).status, 204)
    assert.equal(writes.length, 1)
    assert.match(writes[0].url, /batch_set_candidate_status_for_actor/)
    assert.deepEqual(writes[0].body, {
      p_app_ids: [A],
      p_status: 'withdrawn',
      p_note: `Withdrawn by an admin as a duplicate of application ${B}`,
      p_actor: ADMIN.id,
    })
  })

  it('never leaves someone with no application: 409 if the kept one is already withdrawn', async () => {
    apps[0].status = 'withdrawn'
    assert.equal((await call('POST', '/keep', ADMIN.id, { keep_id: A, withdraw_id: B })).status, 409)
    assert.deepEqual(writes, [])
  })

  it('will not withdraw an application that already has a decision', async () => {
    apps[1].status = 'accepted'
    assert.equal((await call('POST', '/keep', ADMIN.id, { keep_id: A, withdraw_id: B })).status, 409)
    apps[1].status = 'rejected'
    assert.equal((await call('POST', '/keep', ADMIN.id, { keep_id: A, withdraw_id: B })).status, 409)
    assert.deepEqual(writes, [])
  })

  it('an earlier round\'s email does not stop it: they were advanced, not decided', async () => {
    apps[1].decision_notified_at = new Date().toISOString()
    assert.equal((await call('POST', '/keep', ADMIN.id, { keep_id: A, withdraw_id: B })).status, 204)
  })

  it('refuses the same application twice, a missing one, and two cycles', async () => {
    assert.equal((await call('POST', '/keep', ADMIN.id, { keep_id: A, withdraw_id: A })).status, 422)
    assert.equal((await call('POST', '/keep', ADMIN.id, { keep_id: A, withdraw_id: crypto.randomUUID() })).status, 404)
    apps[1].cycle_id = crypto.randomUUID()
    assert.equal((await call('POST', '/dismiss', ADMIN.id, { application_ids: [A, B] })).status, 422)
    assert.deepEqual(writes, [])
  })
})
