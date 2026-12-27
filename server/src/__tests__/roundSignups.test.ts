import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { signupOpen } from '../data/roundSignups'
import { SERVICE_KEY, answerUsers, call, eqFilter, pgrst, user } from './support/worker'

const ADMIN = user('admin')
const MEMBER = user('member')
const OTHER = user('member')
const INACTIVE = user('member', false)
const APPLICANT = user('applicant')
const USERS = [ADMIN, MEMBER, OTHER, INACTIVE, APPLICANT]
const CYCLE_ID = crypto.randomUUID()

let cycle: { is_active: boolean; current_stage: string; current_phase: string } | null
let rows: unknown[]
let writes: { method: string; url: URL; body: any; prefer: string }[]
let reads: URL[]
let keys: (string | null)[]
const realFetch = globalThis.fetch

const PATH = '/api/round-signups'
const body = (over: Record<string, unknown> = {}) => ({
  cycle_id: CYCLE_ID, stage: 'application', signed_up: true, ...over,
})

describe('round sign-ups', () => {
  beforeEach(() => {
    clearActorCache()
    cycle = { is_active: true, current_stage: 'application', current_phase: 'setup' }
    rows = []
    writes = []
    reads = []
    keys = []
    globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.url
      const method = (init?.method || 'GET').toUpperCase()
      const headers = new Headers(init?.headers)
      keys.push(headers.get('apikey'))
      if (url.includes('/rest/v1/round_participants')) {
        if (method === 'GET') {
          reads.push(new URL(url))
          return pgrst(init, rows)
        }
        writes.push({
          method, url: new URL(url), prefer: headers.get('prefer') ?? '',
          body: init?.body ? JSON.parse(init.body as string) : null,
        })
        return new Response(null, { status: method === 'POST' ? 201 : 204 })
      }
      if (url.includes('/rest/v1/users')) {
        // The staff check filters by a list; the actor lookup by one id.
        const list = new URL(url).searchParams.get('id') ?? ''
        if (list.startsWith('in.')) {
          return pgrst(init, USERS.filter((u) => list.includes(u.id) && u.is_active && u.role !== 'applicant'))
        }
        return answerUsers(url, init, USERS)
      }
      if (url.includes('/rest/v1/cycles')) return pgrst(init, eqFilter(url, 'id') === CYCLE_ID ? cycle : null)
      return pgrst(init, null)
    }) as typeof fetch
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('is staff only, to read and to write', async () => {
    for (const [who, status] of [[null, 401], [APPLICANT.id, 403], [INACTIVE.id, 403]] as const) {
      assert.equal((await call('GET', `${PATH}?cycle_id=${CYCLE_ID}`, who)).status, status)
      assert.equal((await call('PUT', PATH, who, body())).status, status)
    }
    assert.equal(writes.length, 0)
  })

  it('a member signs up as themselves, and a repeat does nothing', async () => {
    assert.equal((await call('PUT', PATH, MEMBER.id, body())).status, 204)
    assert.deepEqual(writes[0].body, [{ cycle_id: CYCLE_ID, stage: 'application', user_id: MEMBER.id }])
    assert.equal(writes[0].url.searchParams.get('on_conflict'), 'cycle_id,user_id,stage')
    assert.match(writes[0].prefer, /ignore-duplicates/)
    assert.ok(keys.every((k) => k === SERVICE_KEY))
  })

  it('withdrawing deletes only their own row for that round', async () => {
    assert.equal((await call('PUT', PATH, MEMBER.id, body({ signed_up: false }))).status, 204)
    const { method, url } = writes[0]
    assert.equal(method, 'DELETE')
    assert.equal(url.searchParams.get('user_id'), `in.(${MEMBER.id})`)
    assert.equal(url.searchParams.get('stage'), 'eq.application')
    assert.equal(url.searchParams.get('cycle_id'), `eq.${CYCLE_ID}`)
  })

  it('a member cannot change anyone else, even alongside themselves', async () => {
    for (const user_ids of [[OTHER.id], [MEMBER.id, OTHER.id]]) {
      for (const signed_up of [true, false]) {
        assert.equal((await call('PUT', PATH, MEMBER.id, body({ user_ids, signed_up }))).status, 403)
      }
    }
    assert.equal(writes.length, 0)
  })

  it('locks a member out both ways once the round starts, but not an admin', async () => {
    cycle!.current_phase = 'grading'
    for (const signed_up of [true, false]) {
      const res = await call('PUT', PATH, MEMBER.id, body({ signed_up }))
      assert.equal(res.status, 409)
      assert.match(((await res.json()) as any).detail, /admin/)
    }
    assert.equal(writes.length, 0)
    // Later rounds stay open.
    assert.equal((await call('PUT', PATH, MEMBER.id, body({ stage: 'coffee_chat' }))).status, 204)
    assert.equal((await call('PUT', PATH, ADMIN.id, body({ user_ids: [MEMBER.id], signed_up: false }))).status, 204)
  })

  it('members sign up for the live cycle only; admins may plan another', async () => {
    cycle!.is_active = false
    assert.equal((await call('PUT', PATH, MEMBER.id, body())).status, 409)
    assert.equal((await call('PUT', PATH, ADMIN.id, body())).status, 204)
  })

  it('an admin can sign up active staff, and nobody else', async () => {
    assert.equal((await call('PUT', PATH, ADMIN.id, body({ user_ids: [MEMBER.id, OTHER.id] }))).status, 204)
    assert.equal(writes[0].body.length, 2)
    for (const id of [INACTIVE.id, APPLICANT.id, crypto.randomUUID()]) {
      assert.equal((await call('PUT', PATH, ADMIN.id, body({ user_ids: [MEMBER.id, id] }))).status, 422)
    }
    assert.equal(writes.length, 1)
  })

  it('404 for an unknown cycle, 422 for the decision round', async () => {
    assert.equal((await call('PUT', PATH, ADMIN.id, body({ cycle_id: crypto.randomUUID() }))).status, 404)
    assert.equal((await call('PUT', PATH, ADMIN.id, body({ stage: 'decision' }))).status, 422)
    assert.equal(writes.length, 0)
  })

  it('lists names, asking the database for active staff only', async () => {
    rows = [
      { stage: 'application', user_id: OTHER.id, user: { full_name: 'Zoe', role: 'member', is_active: true } },
      { stage: 'application', user_id: MEMBER.id, user: { full_name: 'Abe', role: 'member', is_active: true } },
    ]
    const res = await call('GET', `${PATH}?cycle_id=${CYCLE_ID}`, MEMBER.id)
    assert.deepEqual(await res.json(), [
      { stage: 'application', user_id: MEMBER.id, full_name: 'Abe' },
      { stage: 'application', user_id: OTHER.id, full_name: 'Zoe' },
    ])
    const q = reads[0].searchParams
    assert.equal(q.get('cycle_id'), `eq.${CYCLE_ID}`)
    assert.equal(q.get('user.is_active'), 'eq.true')
    assert.equal(q.get('user.role'), 'in.(admin,member)')
    // Without !inner the filters above would only blank the name, not drop the row.
    assert.match(q.get('select') ?? '', /users!inner/)
  })

  it('signupOpen: rounds ahead, or the current one in setup', () => {
    const at = (current_stage: string, current_phase: any) => ({ current_stage, current_phase })
    assert.equal(signupOpen(at('coffee_chat', 'setup'), 'application'), false)
    assert.equal(signupOpen(at('coffee_chat', 'setup'), 'coffee_chat'), true)
    for (const phase of ['grading', 'deliberation', 'closed']) {
      assert.equal(signupOpen(at('coffee_chat', phase), 'coffee_chat'), false)
      assert.equal(signupOpen(at('coffee_chat', phase), 'group_showcase'), true)
    }
    assert.equal(signupOpen(at('decision', 'setup'), 'final_round'), false)
    // Interviews are later in the showcase's own round.
    assert.deepEqual(
      ['setup', 'grading', 'deliberation', 'closed'].map((p) => signupOpen(at('group_showcase', p), 'final_round')),
      [true, true, false, false],
    )
  })
})
