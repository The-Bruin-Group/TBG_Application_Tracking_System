import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { SERVICE_KEY, answerUsers, call, eqFilter, pgrst, pgrstError, user } from './support/worker'

const ADMIN = user('admin')
const INACTIVE_ADMIN = user('admin', false)
const MEMBER = user('member')
const APPLICANT = user('applicant')
const USERS = [ADMIN, INACTIVE_ADMIN, MEMBER, APPLICANT]

const CYCLE_ID = crypto.randomUUID()
const EXISTING_ID = crypto.randomUUID()

interface Captured {
  reads: string[]
  inserts: any[]
  updates: { url: string; body: any }[]
  headers: Headers[]
}
let captured: Captured
let existing: { id: string; updated_at?: string } | null
/** Someone else's save lands between the look-up and the write. */
let raced: boolean
let writeError: { code: string; message: string } | null

const realFetch = globalThis.fetch

function installStub() {
  captured = { reads: [], inserts: [], updates: [], headers: [] }

  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method || 'GET').toUpperCase()
    captured.headers.push(new Headers(init?.headers))

    if (url.includes('/rest/v1/users')) return answerUsers(url, init, USERS)

    if (url.includes('/rest/v1/email_templates')) {
      if (method === 'GET') {
        captured.reads.push(url)
        // The save's lookup selects only two columns; the list selects every column.
        if (new URL(url).searchParams.get('select') === 'id,updated_at') return pgrst(init, existing)
        return pgrst(init, [{ id: EXISTING_ID, template_type: 'advance' }])
      }
      const body = JSON.parse(init!.body as string)
      if (writeError) return pgrstError(409, writeError)
      if (method === 'POST') captured.inserts.push(body)
      if (method === 'PATCH') captured.updates.push({ url, body })
      if (raced) return pgrst(init, [])
      return pgrst(init, { id: existing?.id ?? 'new-template', ...body })
    }

    return pgrst(init, null)
  }) as typeof fetch
}

const TEMPLATE = {
  template_type: 'advance',
  subject: 'You advanced!',
  html_body: '<p>Congrats</p>',
  text_body: 'Congrats',
}

describe('templates', () => {
  beforeEach(() => {
    clearActorCache()
    existing = null
    writeError = null
    raced = false
    installStub()
  })

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  describe('who may use them', () => {
    it('401 without a token', async () => {
      assert.equal((await call('GET', `/api/templates/${CYCLE_ID}`, null)).status, 401)
      assert.equal((await call('PUT', `/api/templates/${CYCLE_ID}/advance`, null, TEMPLATE)).status, 401)
    })

    it('403 "admin only" for members, applicants and deactivated admins — nothing read or written', async () => {
      for (const who of [MEMBER, APPLICANT, INACTIVE_ADMIN]) {
        const get = await call('GET', `/api/templates/${CYCLE_ID}`, who.id)
        assert.equal(get.status, 403)
        assert.deepEqual(await get.json(), { detail: 'admin only' })
        assert.equal((await call('PUT', `/api/templates/${CYCLE_ID}/advance`, who.id, TEMPLATE)).status, 403)
      }
      assert.equal(captured.reads.length, 0)
      assert.equal(captured.inserts.length + captured.updates.length, 0)
    })
  })

  describe('GET /api/templates/:cycleId', () => {
    it('reads a cycle\'s templates and the global ones, with named columns', async () => {
      const res = await call('GET', `/api/templates/${CYCLE_ID}`, ADMIN.id)
      assert.equal(res.status, 200)
      assert.equal(new URL(captured.reads[0]).searchParams.get('or'), `(cycle_id.eq.${CYCLE_ID},cycle_id.is.null)`)
      assert.notEqual(new URL(captured.reads[0]).searchParams.get('select'), '*')
    })

    it('`global` lists the cycle-independent defaults', async () => {
      await call('GET', '/api/templates/global', ADMIN.id)
      assert.equal(new URL(captured.reads[0]).searchParams.get('cycle_id'), 'is.null')
    })

    it('a malformed cycle id is 404, not a uuid-cast 500', async () => {
      const res = await call('GET', '/api/templates/not-a-cycle', ADMIN.id)
      assert.equal(res.status, 404)
      assert.equal(captured.reads.length, 0)
    })
  })

  describe('PUT /api/templates/:cycleId/:type', () => {
    it('creates a template the URL names, stamped with the admin', async () => {
      const res = await call('PUT', `/api/templates/${CYCLE_ID}/advance`, ADMIN.id, {
        ...TEMPLATE,
        cycle_id: crypto.randomUUID(), // ignored: the URL decides
        updated_by: MEMBER.id,        // ignored: always the actor
      })
      assert.equal(res.status, 200)
      assert.equal(captured.inserts.length, 1)
      const row = captured.inserts[0]
      assert.equal(row.cycle_id, CYCLE_ID)
      assert.equal(row.template_type, 'advance')
      assert.equal(row.updated_by, ADMIN.id)
      assert.deepEqual(
        Object.keys(row).sort(),
        ['cycle_id', 'html_body', 'subject', 'template_type', 'text_body', 'updated_at', 'updated_by'],
      )
    })

    it('replaces an existing template in place', async () => {
      existing = { id: EXISTING_ID }
      const res = await call('PUT', `/api/templates/${CYCLE_ID}/advance`, ADMIN.id, TEMPLATE)
      assert.equal(res.status, 200)
      assert.equal(captured.inserts.length, 0)
      assert.equal(eqFilter(captured.updates[0].url, 'id'), EXISTING_ID)
    })

    it('refuses a save from an out-of-date page, and writes nothing', async () => {
      const save = (seen_updated_at: string | null) =>
        call('PUT', `/api/templates/${CYCLE_ID}/advance`, ADMIN.id, { ...TEMPLATE, seen_updated_at })
      existing = { id: EXISTING_ID, updated_at: '2026-12-30T10:00:00.5+00:00' }
      // One had an older version open, the other opened it before anyone had saved one.
      for (const seen of ['2026-12-30T09:00:00+00:00', null]) {
        const res = await save(seen)
        assert.equal(res.status, 409)
        assert.equal(((await res.json()) as { code: string }).code, 'stale')
      }
      assert.equal(captured.updates.length + captured.inserts.length, 0)

      assert.equal((await save(existing.updated_at!)).status, 200)
      assert.equal(eqFilter(captured.updates[0].url, 'updated_at'), existing.updated_at)
      raced = true
      assert.equal((await save(existing.updated_at!)).status, 409)
    })

    it('a global template is looked up with cycle_id is null and saved with a null cycle', async () => {
      await call('PUT', '/api/templates/global/advance', ADMIN.id, TEMPLATE)
      assert.equal(new URL(captured.reads[0]).searchParams.get('cycle_id'), 'is.null')
      assert.equal(captured.inserts[0].cycle_id, null)
    })

    it('omitting the plain-text body clears it, as before', async () => {
      const { text_body: _omit, ...noText } = TEMPLATE
      await call('PUT', `/api/templates/${CYCLE_ID}/advance`, ADMIN.id, noText)
      assert.equal(captured.inserts[0].text_body, null)
    })

    it('a concurrent create is a 409 to reload, not a raw 500', async () => {
      writeError = { code: '23505', message: 'duplicate key value violates unique constraint "email_templates_global_type_idx"' }
      const res = await call('PUT', '/api/templates/global/advance', ADMIN.id, TEMPLATE)
      assert.equal(res.status, 409)
      const body = (await res.json()) as { detail: string }
      assert.doesNotMatch(body.detail, /email_templates_global_type_idx/)
    })

    it('a cycle that does not exist is 404', async () => {
      writeError = { code: '23503', message: 'insert or update on table "email_templates" violates foreign key constraint' }
      assert.equal((await call('PUT', `/api/templates/${CYCLE_ID}/advance`, ADMIN.id, TEMPLATE)).status, 404)
    })

    it('any other database error is a generic 500 that leaks nothing', async () => {
      writeError = { code: 'XX000', message: 'internal detail about the table' }
      const res = await call('PUT', `/api/templates/${CYCLE_ID}/advance`, ADMIN.id, TEMPLATE)
      assert.equal(res.status, 500)
      assert.deepEqual(await res.json(), { detail: 'Internal Server Error' })
    })

    it('rejects a malformed cycle id and an over-long type before touching the database', async () => {
      assert.equal((await call('PUT', '/api/templates/nope/advance', ADMIN.id, TEMPLATE)).status, 404)
      assert.equal((await call('PUT', `/api/templates/${CYCLE_ID}/${'x'.repeat(101)}`, ADMIN.id, TEMPLATE)).status, 422)
      assert.equal(captured.reads.length, 0)
    })

    it('every database call uses the service key', async () => {
      await call('PUT', `/api/templates/${CYCLE_ID}/advance`, ADMIN.id, TEMPLATE)
      for (const h of captured.headers) assert.equal(h.get('apikey'), SERVICE_KEY)
    })
  })
})
