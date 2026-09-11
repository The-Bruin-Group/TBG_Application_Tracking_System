import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { app } from '../index'
import { clearActorCache } from '../authz/actor'

const JWT_SECRET = 'super-secret-jwt-key-for-test-suite-only-12345'
const SERVICE_KEY = 'service-role-key'

const ENV = {
  SUPABASE_URL: 'https://stub.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_JWT_SECRET: JWT_SECRET,
  ALLOWED_ORIGINS: '',
}

function makeToken(userId: string): string {
  const b64 = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString('base64url')
  const h = b64({ alg: 'HS256', typ: 'JWT' })
  const p = b64({
    aud: 'authenticated',
    sub: userId,
    role: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 3600,
  })
  const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${h}.${p}`).digest('base64url')
  return `${h}.${p}.${sig}`
}

const ADMIN = { id: crypto.randomUUID(), role: 'admin', is_active: true }
const MEMBER = { id: crypto.randomUUID(), role: 'member', is_active: true }
const INACTIVE_MEMBER = { id: crypto.randomUUID(), role: 'member', is_active: false }
const APPLICANT = { id: crypto.randomUUID(), role: 'applicant', is_active: true }
const USERS = [ADMIN, MEMBER, INACTIVE_MEMBER, APPLICANT]

const APP_ID = crypto.randomUUID()

interface Captured {
  upserts: { url: string; body: any; headers: Headers }[]
  requestHeaders: Headers[]
}
let captured: Captured
let phase: string
let upsertError: { code: string; message: string } | null

const realFetch = globalThis.fetch

function respond(init: RequestInit | undefined, row: unknown | null): Response {
  // supabase-js asks for a single object via this Accept header; otherwise it
  // expects an array and picks the row out itself.
  const accept = new Headers(init?.headers).get('Accept') || ''
  const wantsObject = accept.includes('pgrst.object')
  if (wantsObject && row === null) {
    return new Response(JSON.stringify({ code: 'PGRST116', message: 'no rows' }), {
      status: 406,
      headers: { 'content-type': 'application/json' },
    })
  }
  const body = wantsObject ? row : row === null ? [] : [row]
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

function installStub() {
  captured = { upserts: [], requestHeaders: [] }

  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method || 'GET').toUpperCase()
    const headers = new Headers(init?.headers)
    captured.requestHeaders.push(headers)

    if (url.includes('/rest/v1/users')) {
      const id = new URL(url).searchParams.get('id')?.replace(/^eq\./, '')
      return respond(init, USERS.find((u) => u.id === id) ?? null)
    }

    if (url.includes('/rest/v1/applications')) {
      const id = new URL(url).searchParams.get('id')?.replace(/^eq\./, '')
      if (id !== APP_ID) return respond(init, null)
      return respond(init, {
        id: APP_ID,
        applicant_id: APPLICANT.id,
        cycle_id: 'cycle-1',
        cycle: { current_stage: 'coffee_chat', current_phase: phase, applications_close_at: null },
      })
    }

    if (url.includes('/rest/v1/reviews') && method === 'POST') {
      const body = JSON.parse(init!.body as string)
      captured.upserts.push({ url, body, headers })
      if (upsertError) {
        return new Response(JSON.stringify(upsertError), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        })
      }
      return respond(init, { id: 'review-1', submitted_at: null, ...body })
    }

    return respond(init, null)
  }) as typeof fetch
}

function put(userId: string | null, body: Record<string, unknown>) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (userId) headers.authorization = `Bearer ${makeToken(userId)}`
  return app.request('/api/reviews', { method: 'PUT', headers, body: JSON.stringify(body) }, ENV)
}

const DRAFT = {
  application_id: APP_ID,
  stage: 'coffee_chat',
  scores: { overall: 4 },
  note_fields: { overall: '  strong structure  ' },
}

describe('PUT /api/reviews', () => {
  beforeEach(() => {
    clearActorCache()
    phase = 'grading'
    upsertError = null
    installStub()
  })

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('401 without a token', async () => {
    const res = await put(null, DRAFT)
    assert.equal(res.status, 401)
    assert.equal(captured.upserts.length, 0)
  })

  it('403 for an applicant, with the same detail the old middleware gave', async () => {
    const res = await put(APPLICANT.id, DRAFT)
    assert.equal(res.status, 403)
    assert.deepEqual(await res.json(), { detail: 'staff only' })
    assert.equal(captured.upserts.length, 0)
  })

  it('403 for a deactivated member', async () => {
    const res = await put(INACTIVE_MEMBER.id, DRAFT)
    assert.equal(res.status, 403)
    assert.equal(captured.upserts.length, 0)
  })

  it('404 for an application that does not exist', async () => {
    const res = await put(MEMBER.id, { ...DRAFT, application_id: crypto.randomUUID() })
    assert.equal(res.status, 404)
    assert.equal(captured.upserts.length, 0)
  })

  it('409 for a member outside grading and deliberation — nothing is written', async () => {
    for (const p of ['setup', 'closed']) {
      phase = p
      const res = await put(MEMBER.id, DRAFT)
      assert.equal(res.status, 409, p)
    }
    assert.equal(captured.upserts.length, 0)
  })

  it('a member may save during grading and during deliberation', async () => {
    for (const p of ['grading', 'deliberation']) {
      phase = p
      const res = await put(MEMBER.id, DRAFT)
      assert.equal(res.status, 200, p)
    }
    assert.equal(captured.upserts.length, 2)
  })

  it('an admin may correct a review in any phase', async () => {
    phase = 'closed'
    const res = await put(ADMIN.id, DRAFT)
    assert.equal(res.status, 200)
    assert.equal(captured.upserts[0].body.reviewer_id, ADMIN.id)
  })

  it('writes the actor as reviewer, whatever the body claims', async () => {
    const res = await put(MEMBER.id, { ...DRAFT, reviewer_id: ADMIN.id, reviewerId: ADMIN.id })
    assert.equal(res.status, 200)
    const { body } = captured.upserts[0]
    assert.equal(body.reviewer_id, MEMBER.id)
    assert.deepEqual(
      Object.keys(body).sort(),
      ['application_id', 'note_fields', 'reviewer_id', 'scores', 'stage', 'updated_at'],
    )
  })

  it('a draft never sends submitted_at, so saving cannot un-submit', async () => {
    await put(MEMBER.id, DRAFT)
    assert.equal('submitted_at' in captured.upserts[0].body, false)
  })

  it('submitting stamps submitted_at', async () => {
    await put(MEMBER.id, { ...DRAFT, submit: true })
    assert.equal(typeof captured.upserts[0].body.submitted_at, 'string')
  })

  it('trims notes and upserts on the review key', async () => {
    await put(MEMBER.id, DRAFT)
    const { body, url } = captured.upserts[0]
    assert.deepEqual(body.note_fields, { overall: 'strong structure' })
    assert.match(url, /on_conflict=application_id%2Creviewer_id%2Cstage/)
  })

  it('every database call uses the service key, never the member\'s token', async () => {
    await put(MEMBER.id, DRAFT)
    for (const h of captured.requestHeaders) {
      assert.equal(h.get('apikey'), SERVICE_KEY)
      assert.equal(h.get('Authorization'), `Bearer ${SERVICE_KEY}`)
    }
  })

  it('returns the saved review in the same shape as before', async () => {
    const res = await put(MEMBER.id, DRAFT)
    assert.deepEqual(await res.json(), {
      id: 'review-1',
      application_id: APP_ID,
      reviewer_id: MEMBER.id,
      stage: 'coffee_chat',
      scores: { overall: 4 },
      note_fields: { overall: 'strong structure' },
      submitted_at: null,
    })
  })

  it('a database rejection comes back as 422 with its message', async () => {
    upsertError = { code: 'P0001', message: 'review scores must be integers 1-5 or null, got 7' }
    const res = await put(MEMBER.id, DRAFT)
    assert.equal(res.status, 422)
    assert.deepEqual(await res.json(), { detail: upsertError.message })
  })
})
