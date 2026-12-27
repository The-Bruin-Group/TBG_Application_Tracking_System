import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { SERVICE_KEY, answerUsers, call, eqFilter, pgrst, pgrstError, user } from './support/worker'

const ADMIN = user('admin')
const MEMBER = user('member')
const OTHER_MEMBER = user('member')
const INACTIVE_MEMBER = user('member', false)
const APPLICANT = user('applicant')
const USERS = [ADMIN, MEMBER, OTHER_MEMBER, INACTIVE_MEMBER, APPLICANT]

const CYCLE_ID = crypto.randomUUID()
const APP_ID = crypto.randomUUID()
const MEMBERS_REFERRAL = crypto.randomUUID()
const OTHERS_REFERRAL = crypto.randomUUID()
const REFERRALS = [
  { id: MEMBERS_REFERRAL, author_id: MEMBER.id },
  { id: OTHERS_REFERRAL, author_id: OTHER_MEMBER.id },
]

interface Captured {
  upserts: { url: string; body: any }[]
  deletes: string[]
  headers: Headers[]
}
let captured: Captured
let upsertError: { code: string; message: string } | null

/** Whose application APP_ID is. */
let applicantId: string = APPLICANT.id

const realFetch = globalThis.fetch

function installStub() {
  captured = { upserts: [], deletes: [], headers: [] }

  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method || 'GET').toUpperCase()
    captured.headers.push(new Headers(init?.headers))

    if (url.includes('/rest/v1/users')) return answerUsers(url, init, USERS)

    if (url.includes('/rest/v1/applications')) {
      if (eqFilter(url, 'id') !== APP_ID) return pgrst(init, null)
      return pgrst(init, {
        id: APP_ID,
        applicant_id: applicantId,
        cycle_id: CYCLE_ID,
        cycle: { current_stage: 'application', current_phase: 'grading', applications_close_at: null },
      })
    }

    if (url.includes('/rest/v1/referrals')) {
      if (method === 'POST') {
        const body = JSON.parse(init!.body as string)
        captured.upserts.push({ url, body })
        if (upsertError) return pgrstError(400, upsertError)
        return pgrst(init, { id: 'referral-1', created_at: '2026-09-11T00:00:00Z', ...body })
      }
      if (method === 'DELETE') {
        captured.deletes.push(url)
        return new Response(null, { status: 204 })
      }
      return pgrst(init, REFERRALS.find((r) => r.id === eqFilter(url, 'id')) ?? null)
    }

    return pgrst(init, null)
  }) as typeof fetch
}

const SAVE = { cycle_id: CYCLE_ID, application_id: APP_ID, body: '  Worked with them at Bruin Consulting.  ' }

describe('referrals', () => {
  beforeEach(() => {
    clearActorCache()
    upsertError = null
    installStub()
  })

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  describe('PUT /api/referrals', () => {
    it('nobody refers themselves', async () => {
    applicantId = MEMBER.id
    try {
      const body = { cycle_id: CYCLE_ID, application_id: APP_ID, body: 'Great' }
      assert.equal((await call('PUT', '/api/referrals', MEMBER.id, body)).status, 403)
      assert.equal(captured.upserts.length, 0)
    } finally {
      applicantId = APPLICANT.id
    }
  })

  it('401 without a token', async () => {
      assert.equal((await call('PUT', '/api/referrals', null, SAVE)).status, 401)
    })

    it('403 for an applicant or a deactivated member — nothing written', async () => {
      for (const who of [APPLICANT, INACTIVE_MEMBER]) {
        const res = await call('PUT', '/api/referrals', who.id, SAVE)
        assert.equal(res.status, 403)
        assert.deepEqual(await res.json(), { detail: 'staff only' })
      }
      assert.equal(captured.upserts.length, 0)
    })

    it('404 for an application that does not exist', async () => {
      const res = await call('PUT', '/api/referrals', MEMBER.id, { ...SAVE, application_id: crypto.randomUUID() })
      assert.equal(res.status, 404)
      assert.equal(captured.upserts.length, 0)
    })

    it('422 when the application is not in the named cycle — nothing written', async () => {
      const res = await call('PUT', '/api/referrals', MEMBER.id, { ...SAVE, cycle_id: crypto.randomUUID() })
      assert.equal(res.status, 422)
      assert.deepEqual(await res.json(), { detail: 'application is not in that cycle' })
      assert.equal(captured.upserts.length, 0)
    })

    it('writes the actor as author, whatever the body claims', async () => {
      const res = await call('PUT', '/api/referrals', MEMBER.id, { ...SAVE, author_id: ADMIN.id })
      assert.equal(res.status, 200)
      const { body, url } = captured.upserts[0]
      assert.equal(body.author_id, MEMBER.id)
      assert.deepEqual(Object.keys(body).sort(), ['application_id', 'author_id', 'body', 'cycle_id', 'updated_at'])
      assert.equal(body.cycle_id, CYCLE_ID)
      assert.equal(body.body, 'Worked with them at Bruin Consulting.')
      assert.match(url, /on_conflict=application_id%2Cauthor_id/)
    })

    it('an admin writes their own referral too', async () => {
      await call('PUT', '/api/referrals', ADMIN.id, SAVE)
      assert.equal(captured.upserts[0].body.author_id, ADMIN.id)
    })

    it('returns the saved referral in the same shape as before', async () => {
      const res = await call('PUT', '/api/referrals', MEMBER.id, SAVE)
      const json = (await res.json()) as Record<string, unknown>
      assert.deepEqual(Object.keys(json).sort(), [
        'application_id', 'author_id', 'body', 'created_at', 'cycle_id', 'id', 'updated_at',
      ])
    })

    it('a database rejection comes back as 422 with its message', async () => {
      upsertError = { code: '23514', message: 'new row violates check constraint "referrals_body_check"' }
      const res = await call('PUT', '/api/referrals', MEMBER.id, SAVE)
      assert.equal(res.status, 422)
      assert.deepEqual(await res.json(), { detail: upsertError.message })
    })

    it('every database call uses the service key', async () => {
      await call('PUT', '/api/referrals', MEMBER.id, SAVE)
      for (const h of captured.headers) assert.equal(h.get('apikey'), SERVICE_KEY)
    })
  })

  describe('DELETE /api/referrals/:id', () => {
    it('401 without a token, 403 for an applicant', async () => {
      assert.equal((await call('DELETE', `/api/referrals/${MEMBERS_REFERRAL}`, null)).status, 401)
      assert.equal((await call('DELETE', `/api/referrals/${MEMBERS_REFERRAL}`, APPLICANT.id)).status, 403)
      assert.equal(captured.deletes.length, 0)
    })

    it('a member deletes their own referral, scoped to them', async () => {
      const res = await call('DELETE', `/api/referrals/${MEMBERS_REFERRAL}`, MEMBER.id)
      assert.equal(res.status, 204)
      assert.equal(captured.deletes.length, 1)
      assert.equal(eqFilter(captured.deletes[0], 'id'), MEMBERS_REFERRAL)
      assert.equal(eqFilter(captured.deletes[0], 'author_id'), MEMBER.id)
    })

    it('a member deleting someone else\'s referral gets 403, not a silent 204', async () => {
      const res = await call('DELETE', `/api/referrals/${OTHERS_REFERRAL}`, MEMBER.id)
      assert.equal(res.status, 403)
      assert.equal(captured.deletes.length, 0)
    })

    it('an admin deletes anyone\'s referral', async () => {
      const res = await call('DELETE', `/api/referrals/${OTHERS_REFERRAL}`, ADMIN.id)
      assert.equal(res.status, 204)
      assert.equal(eqFilter(captured.deletes[0], 'id'), OTHERS_REFERRAL)
      assert.equal(eqFilter(captured.deletes[0], 'author_id'), undefined)
    })

    it('404 for a referral that does not exist, or a malformed id', async () => {
      assert.equal((await call('DELETE', `/api/referrals/${crypto.randomUUID()}`, ADMIN.id)).status, 404)
      assert.equal((await call('DELETE', '/api/referrals/not-a-uuid', ADMIN.id)).status, 404)
      assert.equal(captured.deletes.length, 0)
    })
  })
})
