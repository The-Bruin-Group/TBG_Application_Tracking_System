import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { clearActorCache } from '../authz/actor'
import { SERVICE_KEY, answerUsers, call, pgrst, pgrstError, user } from './support/worker'

const ADMIN = user('admin')
const MEMBER = user('member')
const APPLICANT = user('applicant')
const INACTIVE_APPLICANT = user('applicant', false)
const USERS = [ADMIN, MEMBER, APPLICANT, INACTIVE_APPLICANT]

interface Captured {
  rpcs: { url: string; body: any }[]
  storageRemoves: { url: string; body: any }[]
  userLookups: number
  headers: Headers[]
}
let captured: Captured
let rpcResult: unknown
let rpcError: { code: string; message: string } | null
let storageFails: boolean

const realFetch = globalThis.fetch

function installStub() {
  captured = { rpcs: [], storageRemoves: [], userLookups: 0, headers: [] }

  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method || 'GET').toUpperCase()
    captured.headers.push(new Headers(init?.headers))

    if (url.includes('/rest/v1/users')) {
      captured.userLookups++
      return answerUsers(url, init, USERS)
    }

    if (url.includes('/rest/v1/rpc/delete_applicant_account')) {
      captured.rpcs.push({ url, body: JSON.parse(init!.body as string) })
      if (rpcError) return pgrstError(400, rpcError)
      return new Response(JSON.stringify(rpcResult), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    if (url.includes('/storage/v1/object/documents') && method === 'DELETE') {
      captured.storageRemoves.push({ url, body: JSON.parse(init!.body as string) })
      if (storageFails) return new Response(JSON.stringify({ message: 'storage down' }), { status: 500 })
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })
    }

    return pgrst(init, null)
  }) as typeof fetch
}

describe('DELETE /api/account', () => {
  beforeEach(() => {
    clearActorCache()
    rpcResult = { ok: true, deleted_user_id: APPLICANT.id, storage_paths: ['app-1/resume.pdf', 'app-1/headshot.jpg'] }
    rpcError = null
    storageFails = false
    installStub()
  })

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('401 without a token', async () => {
    assert.equal((await call('DELETE', '/api/account', null)).status, 401)
    assert.equal(captured.rpcs.length, 0)
  })

  it('403 for staff — admins and members cannot self-delete here, nothing is called', async () => {
    for (const who of [ADMIN, MEMBER]) {
      const res = await call('DELETE', '/api/account', who.id)
      assert.equal(res.status, 403)
      assert.deepEqual(await res.json(), { detail: 'staff accounts cannot be self-deleted via applicant portal' })
    }
    assert.equal(captured.rpcs.length, 0)
  })

  it('deletes the actor\'s own account — the id comes from the actor, with the service key', async () => {
    const res = await call('DELETE', '/api/account', APPLICANT.id)
    assert.equal(res.status, 204)
    assert.equal(captured.rpcs.length, 1)
    assert.deepEqual(captured.rpcs[0].body, { p_applicant: APPLICANT.id })
    for (const h of captured.headers) assert.equal(h.get('apikey'), SERVICE_KEY)
  })

  it('a deactivated applicant may still delete their account', async () => {
    rpcResult = { ok: true, storage_paths: [] }
    assert.equal((await call('DELETE', '/api/account', INACTIVE_APPLICANT.id)).status, 204)
  })

  it('purges the returned document paths from Storage', async () => {
    await call('DELETE', '/api/account', APPLICANT.id)
    assert.equal(captured.storageRemoves.length, 1)
    const { prefixes } = captured.storageRemoves[0].body
    assert.deepEqual(prefixes.slice(0, 3), ['app-1/resume.pdf', 'app-1/headshot.jpg', 'app-1/headshot-thumb.jpg'])
  })

  it('also purges what they uploaded but never submitted, and nobody else\'s; blank paths are ignored', async () => {
    rpcResult = { ok: true, storage_paths: ['', '  '] }
    assert.equal((await call('DELETE', '/api/account', APPLICANT.id)).status, 204)
    const { prefixes } = captured.storageRemoves[0].body
    assert.ok(prefixes.includes(`${APPLICANT.id}/draft-resume.pdf`))
    assert.ok(prefixes.includes(`${APPLICANT.id}/draft-headshot.png`))
    assert.ok(prefixes.includes(`${APPLICANT.id}/draft-headshot-thumb.jpg`))
    assert.ok(prefixes.every((p: string) => p.startsWith(`${APPLICANT.id}/`)))
  })

  it('a failed Storage purge still answers 204 — the account is already gone', async () => {
    storageFails = true
    assert.equal((await call('DELETE', '/api/account', APPLICANT.id)).status, 204)
    assert.equal(captured.storageRemoves.length, 1)
  })

  it('forgets the cached actor, so the deleted account is not recognized from cache', async () => {
    await call('DELETE', '/api/account', APPLICANT.id)
    const lookupsAfterDelete = captured.userLookups
    await call('DELETE', '/api/account', APPLICANT.id)
    assert.equal(captured.userLookups, lookupsAfterDelete + 1)
  })

  it('maps the function\'s own refusals: missing account 404, guard 403, anything else a generic 500', async () => {
    rpcError = { code: 'P0002', message: 'no such account' }
    assert.equal((await call('DELETE', '/api/account', APPLICANT.id)).status, 404)

    rpcError = { code: '42501', message: 'staff accounts cannot be self-deleted via applicant portal' }
    assert.equal((await call('DELETE', '/api/account', APPLICANT.id)).status, 403)

    rpcError = { code: 'XX000', message: 'internal detail' }
    const res = await call('DELETE', '/api/account', APPLICANT.id)
    assert.equal(res.status, 500)
    assert.deepEqual(await res.json(), { detail: 'Internal Server Error' })
    assert.equal(captured.storageRemoves.length, 0)
  })
})
