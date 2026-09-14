import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { app } from '../index'
import { clearActorCache } from '../authz/actor'
import { ENV, SERVICE_KEY, eqFilter, makeToken, pgrst, pgrstError, user, type UserRow } from './support/worker'

const ADMIN = user('admin')
const MEMBER = user('member')
const APPLICANT = user('applicant')
let users: UserRow[]

interface Captured {
  allowlistUpserts: { url: string; body: any }[]
  allowlistDeletes: string[]
  roleUpdates: { url: string; body: any }[]
  templateReads: string[]
  emails: any[]
  userLookups: Record<string, number>
  headers: Headers[]
}
let captured: Captured
let dbError: { code: string; message: string } | null
let resendFails: boolean
let template: { subject: string; html_body: string } | null

const DOMAIN_ERROR = {
  code: '42501',
  message: 'Staff roles are limited to approved email domains; someone@gmail.com is not on one.',
}

const realFetch = globalThis.fetch

function installStub() {
  captured = { allowlistUpserts: [], allowlistDeletes: [], roleUpdates: [], templateReads: [], emails: [], userLookups: {}, headers: [] }

  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method || 'GET').toUpperCase()
    const body = init?.body ? JSON.parse(init.body as string) : undefined

    if (url.includes('api.resend.com')) {
      captured.emails.push(body)
      if (resendFails) return new Response('boom', { status: 500 })
      return new Response(JSON.stringify({ id: 'email-1' }), { status: 200 })
    }

    captured.headers.push(new Headers(init?.headers))

    if (url.includes('/rest/v1/users')) {
      const id = eqFilter(url, 'id')!
      if (method === 'PATCH') {
        captured.roleUpdates.push({ url, body })
        if (dbError) return pgrstError(403, dbError)
        const target = users.find((u) => u.id === id)
        if (target) target.role = body.role
        return pgrst(init, target ? [{ id }] : [])
      }
      captured.userLookups[id] = (captured.userLookups[id] ?? 0) + 1
      return pgrst(init, users.find((u) => u.id === id) ?? null)
    }

    if (url.includes('/rest/v1/staff_allowlist')) {
      if (method === 'POST') {
        captured.allowlistUpserts.push({ url, body })
        if (dbError) return pgrstError(403, dbError)
        return new Response(null, { status: 201 })
      }
      if (method === 'DELETE') {
        captured.allowlistDeletes.push(url)
        return new Response(null, { status: 204 })
      }
    }

    if (url.includes('/rest/v1/email_templates')) {
      captured.templateReads.push(url)
      return pgrst(init, template)
    }

    return pgrst(init, null)
  }) as typeof fetch
}

function call(method: string, path: string, userId: string | null, body?: unknown, env: Record<string, unknown> = ENV) {
  const headers: Record<string, string> = { 'content-type': 'application/json', origin: 'https://apply.thebruingroup.org' }
  if (userId) headers.authorization = `Bearer ${makeToken(userId)}`
  return Promise.resolve(app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, env))
}

const WITH_EMAIL = { ...ENV, RESEND_API_KEY: 're_test' }
const INVITE = { email: 'New.Member@BruinGroup.org', role: 'member', first_name: 'New', last_name: 'Member' }

describe('team', () => {
  beforeEach(() => {
    clearActorCache()
    users = [ADMIN, MEMBER, APPLICANT].map((u) => ({ ...u }))
    dbError = null
    resendFails = false
    template = null
    installStub()
  })

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('401 without a token, 403 "admin only" for a member on every endpoint', async () => {
    assert.equal((await call('POST', '/api/team/invite', null, INVITE)).status, 401)
    const attempts = [
      call('POST', '/api/team/invite', MEMBER.id, INVITE),
      call('DELETE', '/api/team/invite/someone%40bruingroup.org', MEMBER.id),
      call('PATCH', `/api/team/roles/${APPLICANT.id}`, MEMBER.id, { role: 'admin' }),
    ]
    for (const res of await Promise.all(attempts)) {
      assert.equal(res.status, 403)
      assert.deepEqual(await res.json(), { detail: 'admin only' })
    }
    assert.equal(captured.allowlistUpserts.length + captured.allowlistDeletes.length + captured.roleUpdates.length, 0)
  })

  describe('POST /api/team/invite', () => {
    it('allowlists the address, lower-cased, invited by the admin', async () => {
      await call('POST', '/api/team/invite', ADMIN.id, { ...INVITE, invited_by: MEMBER.id }, WITH_EMAIL)
      const { body, url } = captured.allowlistUpserts[0]
      assert.equal(body.email, 'new.member@bruingroup.org')
      assert.equal(body.role, 'member')
      assert.equal(body.invited_by, ADMIN.id)
      assert.match(url, /on_conflict=email/)
    })

    it('sends the invite with the global team_invite template and answers 204', async () => {
      template = { subject: 'Join us, {{first_name}}', html_body: '<p>Hi {{name}}</p>' }
      const res = await call('POST', '/api/team/invite', ADMIN.id, INVITE, WITH_EMAIL)
      assert.equal(res.status, 204)
      assert.equal(new URL(captured.templateReads[0]).searchParams.get('cycle_id'), 'is.null')
      assert.equal(eqFilter(captured.templateReads[0], 'template_type'), 'team_invite')
      assert.equal(captured.emails.length, 1)
      assert.equal(captured.emails[0].subject, 'Join us, New')
    })

    it('without email configured, saves the invite and answers 200 with a warning', async () => {
      const res = await call('POST', '/api/team/invite', ADMIN.id, INVITE)
      assert.equal(res.status, 200)
      assert.match(((await res.json()) as { warning: string }).warning, /email is not configured/)
      assert.equal(captured.allowlistUpserts.length, 1)
    })

    it('when sending fails, the invite stands and the answer is 200 with a warning', async () => {
      resendFails = true
      const res = await call('POST', '/api/team/invite', ADMIN.id, INVITE, WITH_EMAIL)
      assert.equal(res.status, 200)
      assert.match(((await res.json()) as { warning: string }).warning, /could not be sent/)
    })

    it('an off-domain address gets the friendly message the old route never managed to show', async () => {
      dbError = DOMAIN_ERROR
      const res = await call('POST', '/api/team/invite', ADMIN.id, { ...INVITE, email: 'someone@gmail.com' }, WITH_EMAIL)
      assert.equal(res.status, 422)
      assert.deepEqual(await res.json(), { detail: 'That address is not on an approved club email domain.' })
      assert.equal(captured.emails.length, 0)
    })
  })

  describe('DELETE /api/team/invite/:email', () => {
    it('removes the lower-cased address and is idempotent', async () => {
      assert.equal((await call('DELETE', '/api/team/invite/Someone%40BruinGroup.org', ADMIN.id)).status, 204)
      assert.equal((await call('DELETE', '/api/team/invite/Someone%40BruinGroup.org', ADMIN.id)).status, 204)
      assert.equal(eqFilter(captured.allowlistDeletes[0], 'email'), 'someone@bruingroup.org')
    })
  })

  describe('PATCH /api/team/roles/:userId', () => {
    it('sets the role on that user only', async () => {
      const res = await call('PATCH', `/api/team/roles/${MEMBER.id}`, ADMIN.id, { role: 'admin' })
      assert.equal(res.status, 204)
      assert.deepEqual(captured.roleUpdates[0].body, { role: 'admin' })
      assert.equal(eqFilter(captured.roleUpdates[0].url, 'id'), MEMBER.id)
    })

    it('an unknown user is 404 instead of a 204 that changed nothing; a malformed id too', async () => {
      assert.equal((await call('PATCH', `/api/team/roles/${crypto.randomUUID()}`, ADMIN.id, { role: 'admin' })).status, 404)
      assert.equal((await call('PATCH', '/api/team/roles/not-a-user', ADMIN.id, { role: 'admin' })).status, 404)
    })

    it('an off-domain promotion gets the friendly domain message', async () => {
      dbError = DOMAIN_ERROR
      const res = await call('PATCH', `/api/team/roles/${APPLICANT.id}`, ADMIN.id, { role: 'member' })
      assert.equal(res.status, 422)
      assert.deepEqual(await res.json(), { detail: 'That address is not on an approved club email domain.' })
    })

    it('demoting the last active admin is a 409 with a way forward, not a raw database error', async () => {
      dbError = { code: '23514', message: 'at least one active admin must remain' }
      const res = await call('PATCH', `/api/team/roles/${ADMIN.id}`, ADMIN.id, { role: 'member' })
      assert.equal(res.status, 409)
      assert.match(((await res.json()) as { detail: string }).detail, /promote someone else to admin first/)
    })

    it('a promotion takes effect on the promoted user\'s very next request, not after the cache expires', async () => {
      // Cache MEMBER as a member: they are refused an admin-only action.
      assert.equal((await call('DELETE', '/api/team/invite/x%40bruingroup.org', MEMBER.id)).status, 403)

      assert.equal((await call('PATCH', `/api/team/roles/${MEMBER.id}`, ADMIN.id, { role: 'admin' })).status, 204)

      const lookupsBefore = captured.userLookups[MEMBER.id]
      assert.equal((await call('DELETE', '/api/team/invite/x%40bruingroup.org', MEMBER.id)).status, 204)
      assert.equal(captured.userLookups[MEMBER.id], lookupsBefore + 1)
    })

    it('every database call uses the service key', async () => {
      await call('PATCH', `/api/team/roles/${MEMBER.id}`, ADMIN.id, { role: 'admin' })
      for (const h of captured.headers) assert.equal(h.get('apikey'), SERVICE_KEY)
    })
  })
})
