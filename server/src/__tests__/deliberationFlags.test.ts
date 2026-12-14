import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { app } from '../index'
import { clearActorCache } from '../authz/actor'

/** #165: an admin flags a candidate for one round's deliberation. */

const JWT_SECRET = 'super-secret-jwt-key-for-test-suite-only-12345'
const ENV = {
  SUPABASE_URL: 'https://stub.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_JWT_SECRET: JWT_SECRET,
  RESEND_API_KEY: '',
  ALLOWED_ORIGINS: '',
}

function token(id: string): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const h = b64({ alg: 'HS256', typ: 'JWT' })
  const p = b64({ aud: 'authenticated', sub: id, email: 'x@ucla.edu', role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })
  const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${h}.${p}`).digest('base64url')
  return `${h}.${p}.${sig}`
}

const APP_ID = crypto.randomUUID()
const CYCLE_ID = crypto.randomUUID()
const realFetch = globalThis.fetch

interface Seen {
  upserts: any[]
  deletes: string[]
  events: any[]
}

/** `existing`: whether the flag row is already there before the request. */
function stub(role: string, existing: boolean): Seen {
  const seen: Seen = { upserts: [], deletes: [], events: [] }
  const json = (b: unknown, status = 200) =>
    new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method || 'GET').toUpperCase()
    const body = init?.body ? JSON.parse(init.body as string) : undefined
    if (url.includes('/rest/v1/users?select=id%2Crole%2Cis_active')) {
      const id = new URL(url).searchParams.get('id')?.replace(/^eq\./, '')
      return json([{ id, role, is_active: true }])
    }
    if (url.includes('/rest/v1/applications?select=')) return json({ id: APP_ID, cycle_id: CYCLE_ID })
    if (url.includes('/rest/v1/deliberation_flags')) {
      if (method === 'POST') {
        seen.upserts.push({ body, url })
        return json(existing ? [] : [{ id: 'f1' }]) // ignoreDuplicates returns nothing for a held row
      }
      if (method === 'DELETE') {
        seen.deletes.push(url)
        return json(existing ? [{ id: 'f1' }] : [])
      }
    }
    if (url.includes('/rest/v1/application_events') && method === 'POST') {
      seen.events.push(...(Array.isArray(body) ? body : [body]))
      return json([])
    }
    return json({ detail: 'not found' }, 404)
  }) as typeof fetch
  return seen
}

async function put(userId: string, body: unknown) {
  return app.request(
    `/api/deliberation/candidates/${APP_ID}/flag`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token(userId)}` },
      body: JSON.stringify(body),
    },
    ENV,
  )
}

describe('PUT /api/deliberation/candidates/:id/flag', () => {
  afterEach(() => {
    globalThis.fetch = realFetch
    clearActorCache()
  })

  it('refuses a member with 403 and writes nothing', async () => {
    const seen = stub('member', false)
    const res = await put(crypto.randomUUID(), { stage: 'coffee_chat', flagged: true })
    assert.equal(res.status, 403)
    assert.equal(seen.upserts.length + seen.deletes.length + seen.events.length, 0)
  })

  it('flags for the round, from the application’s own cycle, and records it', async () => {
    const admin = crypto.randomUUID()
    const seen = stub('admin', false)
    const res = await put(admin, { stage: 'coffee_chat', flagged: true })
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { flagged: true })
    assert.equal(seen.upserts.length, 1)
    assert.deepEqual(seen.upserts[0].body, {
      cycle_id: CYCLE_ID,
      application_id: APP_ID,
      stage: 'coffee_chat',
      flagged_by: admin,
    })
    assert.equal(seen.events.length, 1)
    assert.equal(seen.events[0].note, 'flagged in coffee_chat deliberation')
    assert.equal(seen.events[0].actor_id, admin)
  })

  it('files a Final Round flag under Group Showcase, the round the roster reads', async () => {
    const seen = stub('admin', false)
    await put(crypto.randomUUID(), { stage: 'final_round', flagged: true })
    assert.equal(seen.upserts[0].body.stage, 'group_showcase')
  })

  it('records nothing when the flag was already set', async () => {
    const seen = stub('admin', true)
    const res = await put(crypto.randomUUID(), { stage: 'coffee_chat', flagged: true })
    assert.equal(res.status, 200)
    assert.equal(seen.events.length, 0)
  })

  it('clears a flag and records it', async () => {
    const seen = stub('admin', true)
    const res = await put(crypto.randomUUID(), { stage: 'coffee_chat', flagged: false })
    assert.deepEqual(await res.json(), { flagged: false })
    assert.equal(seen.deletes.length, 1)
    assert.match(seen.deletes[0], /stage=eq\.coffee_chat/)
    assert.equal(seen.events[0].note, 'unflagged in coffee_chat deliberation')
  })

  it('refuses a body without a boolean `flagged`', async () => {
    stub('admin', false)
    const res = await put(crypto.randomUUID(), { stage: 'coffee_chat' })
    assert.equal(res.status, 422) // readBody's answer to a schema refusal
  })
})
