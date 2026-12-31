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
const APP_ID = crypto.randomUUID()

interface Captured {
  upserts: { url: string; body: any }[]
  deletes: string[]
  headers: Headers[]
}
let captured: Captured
let checkIns: unknown[] = []
let writeError: { code: string; message: string } | null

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
        applicant_id: APPLICANT.id,
        cycle_id: CYCLE_ID,
        cycle: { current_stage: 'coffee_chat', current_phase: 'grading', applications_close_at: null },
      })
    }

    if (url.includes('/rest/v1/round_attendance')) {
      if (writeError) return pgrstError(400, writeError)
      if (method === 'POST') {
        captured.upserts.push({ url, body: JSON.parse(init!.body as string) })
        return new Response(null, { status: 201 })
      }
      if (method === 'GET') return pgrst(init, checkIns)
      if (method === 'DELETE') {
        captured.deletes.push(url)
        return new Response(null, { status: 204 })
      }
    }

    return pgrst(init, null)
  }) as typeof fetch
}

const CHECK_IN = { cycle_id: CYCLE_ID, application_id: APP_ID, stage: 'coffee_chat' }
const UNDO = { application_id: APP_ID, stage: 'coffee_chat' }

describe('attendance', () => {
  beforeEach(() => {
    clearActorCache()
    writeError = null
    installStub()
  })

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('GET leaves out someone who withdrew, for members only', async () => {
    const row = (application_id: string, status: string) => ({ application_id, stage: 'coffee_chat', checked_in_at: '2026-10-01T00:00:00Z', applications: { status } })
    checkIns = [row('stayed', 'in_progress'), row('cut', 'rejected'), row('left', 'withdrawn')]
    const read = async (who: string) => {
      const res = await call('GET', `/api/attendance?cycle_id=${CYCLE_ID}&stage=coffee_chat`, who)
      return (await res.json()) as { application_id: string }[]
    }
    assert.deepEqual((await read(MEMBER.id)).map((r) => r.application_id), ['stayed', 'cut'])
    const admin = await read(ADMIN.id)
    assert.deepEqual(admin.map((r) => r.application_id), ['stayed', 'cut', 'left'])
    assert.ok(admin.every((r) => !('applications' in r)))
  })

  describe('POST /api/attendance', () => {
    it('401 without a token', async () => {
      assert.equal((await call('POST', '/api/attendance', null, CHECK_IN)).status, 401)
    })

    it('403 for a member — check-in is admin only, as the database always said', async () => {
      const res = await call('POST', '/api/attendance', MEMBER.id, CHECK_IN)
      assert.equal(res.status, 403)
      assert.deepEqual(await res.json(), { detail: 'admin only' })
      assert.equal(captured.upserts.length, 0)
    })

    it('403 for an applicant and for a deactivated admin', async () => {
      for (const who of [APPLICANT, INACTIVE_ADMIN]) {
        assert.equal((await call('POST', '/api/attendance', who.id, CHECK_IN)).status, 403)
      }
      assert.equal(captured.upserts.length, 0)
    })

    it('404 for an application that does not exist', async () => {
      const res = await call('POST', '/api/attendance', ADMIN.id, { ...CHECK_IN, application_id: crypto.randomUUID() })
      assert.equal(res.status, 404)
      assert.equal(captured.upserts.length, 0)
    })

    it('422 when the application is not in the named cycle', async () => {
      const res = await call('POST', '/api/attendance', ADMIN.id, { ...CHECK_IN, cycle_id: crypto.randomUUID() })
      assert.equal(res.status, 422)
      assert.equal(captured.upserts.length, 0)
    })

    it('records the admin who checked the applicant in, on the round key', async () => {
      const res = await call('POST', '/api/attendance', ADMIN.id, { ...CHECK_IN, checked_in_by: MEMBER.id })
      assert.equal(res.status, 204)
      const { body, url } = captured.upserts[0]
      assert.equal(body.checked_in_by, ADMIN.id)
      assert.equal(body.cycle_id, CYCLE_ID)
      assert.deepEqual(
        Object.keys(body).sort(),
        ['application_id', 'checked_in_at', 'checked_in_by', 'cycle_id', 'stage'],
      )
      assert.match(url, /on_conflict=application_id%2Cstage/)
    })

    it('a database rejection comes back as 422', async () => {
      writeError = { code: '23503', message: 'insert or update violates foreign key constraint' }
      const res = await call('POST', '/api/attendance', ADMIN.id, CHECK_IN)
      assert.equal(res.status, 422)
    })

    it('every database call uses the service key', async () => {
      await call('POST', '/api/attendance', ADMIN.id, CHECK_IN)
      for (const h of captured.headers) assert.equal(h.get('apikey'), SERVICE_KEY)
    })
  })

  describe('DELETE /api/attendance', () => {
    it('401 without a token', async () => {
      assert.equal((await call('DELETE', '/api/attendance', null, UNDO)).status, 401)
    })

    it('403 for a member instead of a 204 that deleted nothing', async () => {
      const res = await call('DELETE', '/api/attendance', MEMBER.id, UNDO)
      assert.equal(res.status, 403)
      assert.equal(captured.deletes.length, 0)
    })

    it('an admin undoes a check-in by application and round', async () => {
      const res = await call('DELETE', '/api/attendance', ADMIN.id, UNDO)
      assert.equal(res.status, 204)
      assert.equal(captured.deletes.length, 1)
      assert.equal(eqFilter(captured.deletes[0], 'application_id'), APP_ID)
      assert.equal(eqFilter(captured.deletes[0], 'stage'), 'coffee_chat')
    })

    it('undo is idempotent: a second undo is still 204', async () => {
      assert.equal((await call('DELETE', '/api/attendance', ADMIN.id, UNDO)).status, 204)
      assert.equal((await call('DELETE', '/api/attendance', ADMIN.id, UNDO)).status, 204)
    })
  })
})
