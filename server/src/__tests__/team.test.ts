import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { ENV, SERVICE_KEY, eqFilter, makeToken, pgrst, pgrstError, user, type UserRow } from './support/worker'
import { app } from '../index'

const ADMIN = user('admin')
const MEMBER = user('member')
const APPLICANT = user('applicant')
let users: UserRow[]

interface Captured {
  roleUpdates: { url: string; body: any }[]
  userSearches: string[]
  userLookups: Record<string, number>
  headers: Headers[]
}
let captured: Captured
let dbError: { code: string; message: string } | null
// Staff roles are granted by promoting an existing account; these drive the
// conflict-of-interest flag the search returns.
let activeCycle: { id: string } | null
let activeAppApplicantIds: string[]

const DOMAIN_ERROR = {
  code: '42501',
  message: 'Staff roles are limited to approved email domains; someone@gmail.com is not on one.',
}

const realFetch = globalThis.fetch

function installStub() {
  captured = { roleUpdates: [], userSearches: [], userLookups: {}, headers: [] }

  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method || 'GET').toUpperCase()
    const body = init?.body ? JSON.parse(init.body as string) : undefined

    captured.headers.push(new Headers(init?.headers))

    if (url.includes('/rest/v1/users')) {
      if (method === 'PATCH') {
        captured.roleUpdates.push({ url, body })
        if (dbError) return pgrstError(403, dbError)
        const id = eqFilter(url, 'id')!
        const target = users.find((u) => u.id === id)
        if (target) target.role = body.role
        return pgrst(init, target ? [{ id }] : [])
      }
      // The promote search: an or() filter over name/email, scoped to applicants.
      if (url.includes('or=')) {
        captured.userSearches.push(url)
        const applicants = users
          .filter((u) => u.role === 'applicant')
          .map((u) => ({
            id: u.id,
            full_name: 'Test Applicant',
            first_name: 'Test',
            last_name: 'Applicant',
            email: `${u.id}@g.ucla.edu`,
          }))
        return pgrst(init, applicants)
      }
      // Otherwise it is the actor lookup by id.
      const id = eqFilter(url, 'id')!
      captured.userLookups[id] = (captured.userLookups[id] ?? 0) + 1
      return pgrst(init, users.find((u) => u.id === id) ?? null)
    }

    if (url.includes('/rest/v1/cycles')) {
      return pgrst(init, activeCycle)
    }

    if (url.includes('/rest/v1/applications')) {
      return pgrst(init, activeAppApplicantIds.map((applicant_id) => ({ applicant_id })))
    }

    return pgrst(init, null)
  }) as typeof fetch
}

function call(method: string, path: string, userId: string | null, body?: unknown, env: Record<string, unknown> = ENV) {
  const headers: Record<string, string> = { 'content-type': 'application/json', origin: 'https://apply.thebruingroup.org' }
  if (userId) headers.authorization = `Bearer ${makeToken(userId)}`
  return Promise.resolve(app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, env))
}

describe('team', () => {
  beforeEach(() => {
    clearActorCache()
    users = [ADMIN, MEMBER, APPLICANT].map((u) => ({ ...u }))
    dbError = null
    activeCycle = { id: 'cycle-1' }
    activeAppApplicantIds = []
    installStub()
  })

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('401 without a token, 403 "admin only" for a member on every endpoint', async () => {
    assert.equal((await call('GET', '/api/team/users/search?q=ab', null)).status, 401)
    const attempts = [
      call('GET', '/api/team/users/search?q=ab', MEMBER.id),
      call('PATCH', `/api/team/roles/${APPLICANT.id}`, MEMBER.id, { role: 'admin' }),
    ]
    for (const res of await Promise.all(attempts)) {
      assert.equal(res.status, 403)
      assert.deepEqual(await res.json(), { detail: 'admin only' })
    }
    // Neither request reached the database: authorization is checked first.
    assert.equal(captured.userSearches.length + captured.roleUpdates.length, 0)
  })

  describe('GET /api/team/users/search', () => {
    it('returns applicant accounts and scopes the query to role=applicant', async () => {
      const res = await call('GET', '/api/team/users/search?q=test', ADMIN.id)
      assert.equal(res.status, 200)
      const rows = (await res.json()) as { id: string }[]
      assert.equal(rows.length, 1)
      assert.equal(rows[0].id, APPLICANT.id)
      assert.equal(eqFilter(captured.userSearches[0], 'role'), 'applicant')
    })

    it('flags an applicant who has an application in the active cycle', async () => {
      activeAppApplicantIds = [APPLICANT.id]
      const res = await call('GET', '/api/team/users/search?q=test', ADMIN.id)
      const rows = (await res.json()) as { active_application: boolean }[]
      assert.equal(rows[0].active_application, true)
    })

    it('does not flag an applicant with no active-cycle application', async () => {
      const res = await call('GET', '/api/team/users/search?q=test', ADMIN.id)
      const rows = (await res.json()) as { active_application: boolean }[]
      assert.equal(rows[0].active_application, false)
    })

    it('sanitizes the term so it cannot inject extra PostgREST filters', async () => {
      await call('GET', `/api/team/users/search?q=${encodeURIComponent('al,(ice)')}`, ADMIN.id)
      const or = new URL(captured.userSearches[0]).searchParams.get('or')
      // The comma and parens are stripped, so the or() still holds exactly the
      // two intended ilike conditions — the user's comma cannot add a third.
      assert.equal(or, '(email.ilike.*al ice*,full_name.ilike.*al ice*)')
    })

    it('rejects a term shorter than two characters', async () => {
      assert.equal((await call('GET', '/api/team/users/search?q=a', ADMIN.id)).status, 422)
      assert.equal(captured.userSearches.length, 0)
    })
  })

  describe('PATCH /api/team/roles/:userId', () => {
    it('sets the role on that user only', async () => {
      const res = await call('PATCH', `/api/team/roles/${MEMBER.id}`, ADMIN.id, { role: 'admin' })
      assert.equal(res.status, 204)
      assert.deepEqual(captured.roleUpdates[0].body, { role: 'admin' })
      assert.equal(eqFilter(captured.roleUpdates[0].url, 'id'), MEMBER.id)
    })

    it('takes club access away, and the next request is refused', async () => {
      assert.notEqual((await call('GET', '/api/team/members', MEMBER.id)).status, 403)
      assert.equal((await call('PATCH', `/api/team/roles/${MEMBER.id}`, ADMIN.id, { role: 'applicant' })).status, 204)
      assert.equal((await call('GET', '/api/team/members', MEMBER.id)).status, 403)
      assert.equal((await call('PATCH', `/api/team/roles/${MEMBER.id}`, ADMIN.id, { role: 'owner' })).status, 422)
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
      assert.equal((await call('GET', '/api/team/users/search?q=ab', MEMBER.id)).status, 403)

      assert.equal((await call('PATCH', `/api/team/roles/${MEMBER.id}`, ADMIN.id, { role: 'admin' })).status, 204)

      const lookupsBefore = captured.userLookups[MEMBER.id]
      assert.equal((await call('GET', '/api/team/users/search?q=ab', MEMBER.id)).status, 200)
      assert.equal(captured.userLookups[MEMBER.id], lookupsBefore + 1)
    })

    it('every database call uses the service key', async () => {
      await call('PATCH', `/api/team/roles/${MEMBER.id}`, ADMIN.id, { role: 'admin' })
      for (const h of captured.headers) assert.equal(h.get('apikey'), SERVICE_KEY)
    })
  })
})
