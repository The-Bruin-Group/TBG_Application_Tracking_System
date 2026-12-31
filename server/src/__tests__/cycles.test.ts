import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { SERVICE_KEY, answerUsers, call, eqFilter, pgrst, pgrstError, user } from './support/worker'

// Stage 2a: the session profile and the cycles every screen starts from.

const ADMIN = user('admin')
const INACTIVE_ADMIN = user('admin', false)
const MEMBER = user('member')
const APPLICANT = user('applicant')
const USERS = [ADMIN, INACTIVE_ADMIN, MEMBER, APPLICANT]

const CYCLE_ID = crypto.randomUUID()

interface Captured {
  gets: string[]
  writes: { url: string; method: string; body: any }[]
  rpcs: { name: string; body: any }[]
  storage: { url: string; method: string; body: any }[]
  headers: Headers[]
}
let captured: Captured
let rpcError: { code: string; message: string } | null
let rpcResult: unknown
let storageFails: boolean
let updatedRows: unknown[]
let profiles: Record<string, unknown>

const realFetch = globalThis.fetch

function installStub() {
  captured = { gets: [], writes: [], rpcs: [], storage: [], headers: [] }
  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method || 'GET').toUpperCase()
    const body = init?.body ? JSON.parse(init.body as string) : undefined
    captured.headers.push(new Headers(init?.headers))

    if (url.includes('/storage/v1/')) {
      captured.storage.push({ url, method, body })
      if (storageFails) return pgrstError(500, { code: '500', message: 'storage down' })
      return Response.json([])
    }
    if (url.includes('/rest/v1/users')) {
      if (url.includes('avatar_path')) return pgrst(init, profiles[eqFilter(url, 'id')!] ?? null)
      return answerUsers(url, init, USERS)
    }
    const rpc = url.match(/\/rest\/v1\/rpc\/([a-z_]+)/)
    if (rpc) {
      captured.rpcs.push({ name: rpc[1], body })
      if (rpcError) return pgrstError(400, rpcError)
      return Response.json(rpcResult)
    }
    if (url.includes('/rest/v1/questions')) {
      captured.gets.push(url)
      return Response.json([{ id: 'q1', prompt: 'Why TBG?' }])
    }
    if (url.includes('/rest/v1/cycles')) {
      if (method === 'GET') {
        captured.gets.push(url)
        return Response.json([{ id: CYCLE_ID, name: 'Fall 2026' }])
      }
      captured.writes.push({ url, method, body })
      return Response.json(updatedRows)
    }
    throw new Error(`unexpected fetch in test: ${method} ${url}`)
  }) as typeof fetch
}

const NEW_CYCLE = {
  name: 'Fall 2027',
  season: 'fall',
  year: 2027,
  applications_open_at: '2027-09-01T07:00:00.000Z',
  applications_close_at: '2027-09-20T07:00:00.000Z',
  decisions_release_at: null,
  activate: false,
}

const ADMIN_ACTIONS: [string, string, unknown?][] = [
  ['POST', '/api/cycles', NEW_CYCLE],
  ['PATCH', `/api/cycles/${CYCLE_ID}`, { current_phase: 'grading' }],
  ['POST', `/api/cycles/${CYCLE_ID}/activate`],
  ['POST', `/api/cycles/${CYCLE_ID}/close`],
  ['DELETE', `/api/cycles/${CYCLE_ID}`],
]

describe('GET /api/me', () => {
  beforeEach(() => {
    clearActorCache()
    profiles = {}
    installStub()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('401 without a token', async () => {
    assert.equal((await call('GET', '/api/me', null)).status, 401)
  })

  it('answers the caller\'s own row, looked up by the token\'s subject', async () => {
    profiles[APPLICANT.id] = { id: APPLICANT.id, full_name: 'Jo Bruin', role: 'applicant' }
    const res = await call('GET', '/api/me', APPLICANT.id)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), profiles[APPLICANT.id])
  })

  it('404 while the signup row is not there yet — the session retries on it', async () => {
    const res = await call('GET', '/api/me', crypto.randomUUID())
    assert.equal(res.status, 404)
  })
})

describe('/api/cycles', () => {
  beforeEach(() => {
    clearActorCache()
    rpcError = null
    rpcResult = { id: crypto.randomUUID() }
    storageFails = false
    updatedRows = [{ id: CYCLE_ID }]
    installStub()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('401 without a token', async () => {
    assert.equal((await call('GET', '/api/cycles', null)).status, 401)
  })

  it('anyone signed in lists cycles, with the columns spelled out', async () => {
    for (const who of [APPLICANT, MEMBER, ADMIN]) {
      const res = await call('GET', '/api/cycles', who.id)
      assert.equal(res.status, 200, who.role)
    }
    for (const url of captured.gets) {
      const select = new URL(url).searchParams.get('select')!
      assert.doesNotMatch(select, /\*/)
    }
  })

  it('anyone signed in reads a cycle\'s questions, in form order', async () => {
    const res = await call('GET', `/api/cycles/${CYCLE_ID}/questions`, APPLICANT.id)
    assert.deepEqual(await res.json(), [{ id: 'q1', prompt: 'Why TBG?' }])
    const url = new URL(captured.gets.at(-1)!)
    assert.equal(url.searchParams.get('cycle_id'), `eq.${CYCLE_ID}`)
    assert.equal(url.searchParams.get('order'), 'position.asc')
    assert.doesNotMatch(url.searchParams.get('select')!, /is_scored|blind_visible/)
  })

  it('every admin action is 403 for members, applicants and deactivated admins, and calls nothing', async () => {
    for (const who of [MEMBER, APPLICANT, INACTIVE_ADMIN]) {
      for (const [method, path, body] of ADMIN_ACTIONS) {
        const res = await call(method, path, who.id, body)
        assert.equal(res.status, 403, `${who.role} ${method} ${path}`)
      }
    }
    assert.deepEqual(captured.rpcs, [])
    assert.deepEqual(captured.writes, [])
    assert.deepEqual(captured.storage, [])
  })

  it('create passes the form to create_cycle and answers the new id', async () => {
    const res = await call('POST', '/api/cycles', ADMIN.id, NEW_CYCLE)
    assert.equal(res.status, 201)
    assert.deepEqual(await res.json(), rpcResult)
    assert.equal(captured.rpcs[0].name, 'create_cycle')
    assert.equal(captured.rpcs[0].body.p_season, 'fall')
    assert.equal(captured.rpcs[0].body.p_copy_questions_from, null)
  })

  it('the cycle functions\' own refusals reach the admin; anything else is a 500', async () => {
    rpcError = { code: '22000', message: 'Applications must close after they open.' }
    let res = await call('POST', '/api/cycles', ADMIN.id, NEW_CYCLE)
    assert.equal(res.status, 422)
    assert.deepEqual(await res.json(), { detail: 'Applications must close after they open.' })

    rpcError = { code: '23505', message: 'A fall 2027 cycle already exists.' }
    assert.equal((await call('POST', '/api/cycles', ADMIN.id, NEW_CYCLE)).status, 409)

    rpcError = { code: '42501', message: 'Close the cycle before deleting it.' }
    res = await call('DELETE', `/api/cycles/${CYCLE_ID}`, ADMIN.id)
    assert.equal(res.status, 409)
    assert.deepEqual(await res.json(), { detail: 'Close the cycle before deleting it.' })

    rpcError = { code: '22000', message: 'No such cycle.' }
    assert.equal((await call('POST', `/api/cycles/${CYCLE_ID}/activate`, ADMIN.id)).status, 404)

    rpcError = { code: 'XX000', message: 'internal detail' }
    res = await call('POST', `/api/cycles/${CYCLE_ID}/close`, ADMIN.id)
    assert.equal(res.status, 500)
    assert.deepEqual(await res.json(), { detail: 'Internal Server Error' })
  })

  it('the round update writes only the stage and phase', async () => {
    const res = await call('PATCH', `/api/cycles/${CYCLE_ID}`, ADMIN.id, {
      current_stage: 'coffee_chat',
      is_active: false,
      name: 'Renamed',
    })
    assert.equal(res.status, 204)
    assert.deepEqual(captured.writes[0].body, { current_stage: 'coffee_chat' })
  })

  it('refuses to move a cycle that is no longer where the page showed it', async () => {
    const move = () => call('PATCH', `/api/cycles/${CYCLE_ID}`, ADMIN.id, {
      current_phase: 'grading',
      seen: { current_stage: 'application', current_phase: 'closed' },
    })
    assert.equal((await move()).status, 204)
    const url = captured.writes[0].url
    assert.equal(eqFilter(url, 'current_stage'), 'application')
    assert.equal(eqFilter(url, 'current_phase'), 'closed')
    assert.deepEqual(captured.writes[0].body, { current_phase: 'grading' })

    updatedRows = []
    const res = await move()
    assert.equal(res.status, 409)
    assert.equal(((await res.json()) as { code: string }).code, 'stale')
  })

  it('a stale tab moving to Final Round lands on the round it is part of', async () => {
    await call('PATCH', `/api/cycles/${CYCLE_ID}`, ADMIN.id, { current_stage: 'final_round' })
    assert.deepEqual(captured.writes[0].body, { current_stage: 'group_showcase' })
  })

  it('the round update is 422 with nothing to change and 404 for an unknown cycle', async () => {
    assert.equal((await call('PATCH', `/api/cycles/${CYCLE_ID}`, ADMIN.id, {})).status, 422)
    updatedRows = []
    assert.equal((await call('PATCH', `/api/cycles/${CYCLE_ID}`, ADMIN.id, { current_phase: 'closed' })).status, 404)
  })

  it('delete removes the cohort\'s files through Storage, in the Worker', async () => {
    rpcResult = { storage_paths: ['a/resume.pdf', 'b/headshot.jpg', ''] }
    const res = await call('DELETE', `/api/cycles/${CYCLE_ID}`, ADMIN.id)
    assert.deepEqual(await res.json(), { unremoved_files: 0 })
    assert.equal(captured.storage.length, 1)
    assert.deepEqual(captured.storage[0].body, { prefixes: ['a/resume.pdf', 'b/headshot.jpg', 'b/headshot-thumb.jpg'] })
  })

  it('a failed file removal is reported, not hidden and not a failed delete', async () => {
    rpcResult = { storage_paths: ['a/resume.pdf', 'b/headshot.jpg'] }
    storageFails = true
    const res = await call('DELETE', `/api/cycles/${CYCLE_ID}`, ADMIN.id)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { unremoved_files: 2 })
  })

  it('every database and storage call uses the service key', async () => {
    rpcResult = { storage_paths: ['a/resume.pdf'] }
    await call('DELETE', `/api/cycles/${CYCLE_ID}`, ADMIN.id)
    await call('GET', '/api/cycles', MEMBER.id)
    for (const h of captured.headers) assert.equal(h.get('apikey'), SERVICE_KEY)
  })
})
