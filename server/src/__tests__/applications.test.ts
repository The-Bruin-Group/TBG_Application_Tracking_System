import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { answerUsers, call, pgrst, pgrstError, user } from './support/worker'

// The applicant form (submit, edit) and the admin's single advance, run in-
// process against a stubbed PostgREST. These pin who may write what; whether
// the rows satisfy the schema is the database suite's job.

const APPLICANT = user('applicant')
const OTHER_APPLICANT = user('applicant')
const MEMBER = user('member')
const ADMIN = user('admin')
const INACTIVE_ADMIN = user('admin', false)
const USERS = [APPLICANT, OTHER_APPLICANT, MEMBER, ADMIN, INACTIVE_ADMIN]

const APP_ID = crypto.randomUUID()

const OPEN = new Date(Date.now() + 86_400_000).toISOString()

interface Write {
  table: string
  method: string
  url: string
  body: any
}

let writes: Write[]
let headers: Headers[]
let gets: string[]
let state: {
  cycle: { current_stage: string; applications_close_at: string } | null
  app: Record<string, any> | null
  fail: { table: string; method: string; error: { code: string; message: string } } | null
}

const realFetch = globalThis.fetch

function installStub() {
  writes = []
  headers = []
  gets = []
  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method || 'GET').toUpperCase()
    headers.push(new Headers(init?.headers))
    if (url.includes('/rest/v1/users')) return answerUsers(url, init, USERS)

    const table = new URL(url).pathname.replace('/rest/v1/', '')
    if (method !== 'GET') {
      writes.push({ table, method, url, body: init?.body ? JSON.parse(init.body as string) : undefined })
      if (state.fail && state.fail.table === table && state.fail.method === method) {
        return pgrstError(400, state.fail.error)
      }
      // Remember an inserted application, so the read-back finds it.
      if (table === 'applications' && method === 'POST') state.app = writes.at(-1)!.body
      // The transition RPCs answer with the number of applications they changed.
      // PostgREST sends a scalar result as bare JSON, not wrapped in an array.
      if (table === 'rpc/batch_advance_candidates_for_actor' || table === 'rpc/batch_set_candidate_status_for_actor') {
        return Response.json(state.app ? 1 : 0)
      }
      return pgrst(init, null)
    }

    gets.push(url)
    if (table === 'cycles') return pgrst(init, state.cycle)
    if (table === 'applications') {
      if (!state.app) return pgrst(init, null)
      return pgrst(init, { ...state.app, cycle: state.cycle })
    }
    return pgrst(init, null)
  }) as typeof fetch
}

describe('applications: advance', () => {
  beforeEach(() => {
    clearActorCache()
    state = {
      cycle: { current_stage: 'application', applications_close_at: OPEN },
      app: { id: APP_ID, applicant_id: APPLICANT.id, stage: 'application', status: 'rejected' },
      fail: null,
    }
    installStub()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('members and deactivated admins get 403 and nothing is written', async () => {
    for (const who of [MEMBER, INACTIVE_ADMIN, APPLICANT]) {
      const res = await call('POST', `/api/applications/${APP_ID}/advance`, who.id)
      assert.equal(res.status, 403)
    }
    assert.deepEqual(writes, [])
  })

  it('an admin advances one round and is recorded as the actor', async () => {
    const res = await call('POST', `/api/applications/${APP_ID}/advance`, ADMIN.id)
    assert.deepEqual(await res.json(), { stage: 'coffee_chat', status: 'in_progress' })
    // One RPC moves the row and records the event in a single transaction.
    assert.deepEqual(writes.map((w) => [w.table, w.method, w.body]), [
      [
        'rpc/batch_advance_candidates_for_actor',
        'POST',
        { p_app_ids: [APP_ID], p_target_stage: 'coffee_chat', p_actor: ADMIN.id },
      ],
    ])
  })

  it('a failed move is a 500 and nothing else is written', async () => {
    state.fail = {
      table: 'rpc/batch_advance_candidates_for_actor',
      method: 'POST',
      error: { code: '42501', message: 'callable only by the service role' },
    }
    const res = await call('POST', `/api/applications/${APP_ID}/advance`, ADMIN.id)
    assert.equal(res.status, 500)
    assert.deepEqual(writes.map((w) => w.table), ['rpc/batch_advance_candidates_for_actor'])
  })

  it('an application deleted mid-advance is 404', async () => {
    installStub()
    const stubbed = globalThis.fetch
    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.url
      if (url.includes('/rest/v1/rpc/')) state.app = null
      return stubbed(input, init)
    }) as typeof fetch
    assert.equal((await call('POST', `/api/applications/${APP_ID}/advance`, ADMIN.id)).status, 404)
  })

  it('the last round is a no-op', async () => {
    state.app!.stage = 'decision'
    const res = await call('POST', `/api/applications/${APP_ID}/advance`, ADMIN.id)
    assert.deepEqual(await res.json(), { stage: 'decision', status: 'rejected' })
    assert.deepEqual(writes, [])
  })

  it('an unknown application is 404', async () => {
    state.app = null
    assert.equal((await call('POST', `/api/applications/${APP_ID}/advance`, ADMIN.id)).status, 404)
  })
})
