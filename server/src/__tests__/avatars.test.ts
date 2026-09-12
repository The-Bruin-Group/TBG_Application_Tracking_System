import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { SERVICE_KEY, answerUsers, call, user } from './support/worker'

// Stage 2e: staff photos. Staff read any colleague's; each writes only their
// own, at a path the Worker builds.

const MEMBER = user('member')
const COLLEAGUE = user('member')
const APPLICANT = user('applicant')
const USERS = [MEMBER, COLLEAGUE, APPLICANT]

let signedUploads: string[]
let removed: string[][]
let signedReads: string[]
let userWrites: { url: URL; body: any }[]
let headers: Headers[]

const realFetch = globalThis.fetch

function installStub() {
  signedUploads = []
  removed = []
  signedReads = []
  userWrites = []
  headers = []
  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method || 'GET').toUpperCase()
    headers.push(new Headers(init?.headers))
    const upload = url.match(/\/storage\/v1\/object\/upload\/sign\/avatars\/(.+)$/)
    if (upload) {
      signedUploads.push(decodeURIComponent(upload[1]))
      return Response.json({ url: `/object/upload/sign/avatars/${upload[1]}?token=t` })
    }
    if (url.endsWith('/storage/v1/object/avatars') && method === 'DELETE') {
      removed.push(JSON.parse(init!.body as string).prefixes)
      return Response.json([])
    }
    if (url.endsWith('/storage/v1/object/sign/avatars')) {
      const { paths } = JSON.parse(init!.body as string) as { paths: string[] }
      signedReads.push(...paths)
      return Response.json(paths.map((path) => ({ path, signedURL: `/object/sign/avatars/${path}?t=1`, error: null })))
    }
    if (url.includes('/rest/v1/users') && method === 'GET') return answerUsers(url, init, USERS)
    if (url.includes('/rest/v1/users')) {
      userWrites.push({ url: new URL(url), body: JSON.parse(init!.body as string) })
      return Response.json([])
    }
    throw new Error(`unexpected fetch in test: ${method} ${url}`)
  }) as typeof fetch
}

describe('staff photos', () => {
  beforeEach(() => {
    clearActorCache()
    installStub()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('applicants can do none of it, and nothing is touched', async () => {
    assert.equal((await call('POST', '/api/me/avatar/upload-url', APPLICANT.id, { ext: 'png' })).status, 403)
    assert.equal((await call('PUT', '/api/me/avatar', APPLICANT.id, { ext: 'png' })).status, 403)
    assert.equal((await call('DELETE', '/api/me/avatar', APPLICANT.id)).status, 403)
    assert.equal((await call('POST', '/api/team/avatars/signed-urls', APPLICANT.id, { paths: [`staff/${MEMBER.id}.png`] })).status, 403)
    assert.deepEqual([signedUploads, removed, signedReads, userWrites], [[], [], [], []])
  })

  it('the upload goes to the caller\'s own path, whatever the request says; jpeg is stored as jpg', async () => {
    const res = await call('POST', '/api/me/avatar/upload-url', MEMBER.id, { ext: 'JPEG', path: `staff/${COLLEAGUE.id}.png` })
    assert.deepEqual(await res.json(), { path: `staff/${MEMBER.id}.jpg`, token: 't' })
    assert.deepEqual(signedUploads, [`staff/${MEMBER.id}.jpg`])
    assert.equal((await call('POST', '/api/me/avatar/upload-url', MEMBER.id, { ext: 'gif' })).status, 422)
  })

  it('using the photo writes only your own row and clears your other formats', async () => {
    const res = await call('PUT', '/api/me/avatar', MEMBER.id, { ext: 'webp' })
    assert.deepEqual(await res.json(), { path: `staff/${MEMBER.id}.webp` })
    assert.deepEqual(userWrites[0].body, { avatar_path: `staff/${MEMBER.id}.webp` })
    assert.equal(userWrites[0].url.searchParams.get('id'), `eq.${MEMBER.id}`)
    assert.deepEqual(removed, [[`staff/${MEMBER.id}.png`, `staff/${MEMBER.id}.jpg`]])
  })

  it('removing clears the column and every format', async () => {
    assert.equal((await call('DELETE', '/api/me/avatar', MEMBER.id)).status, 204)
    assert.deepEqual(userWrites[0].body, { avatar_path: null })
    assert.equal(removed[0].length, 3)
  })

  it('staff read colleagues\' photos; nothing but a photo path is signed', async () => {
    const res = await call('POST', '/api/team/avatars/signed-urls', MEMBER.id, {
      paths: [`staff/${COLLEAGUE.id}.png`, `staff/${COLLEAGUE.id}.png/../x`, `${crypto.randomUUID()}/resume.pdf`, 'staff/not-a-uuid.png'],
    })
    assert.deepEqual(Object.keys((await res.json()) as object), [`staff/${COLLEAGUE.id}.png`])
    assert.deepEqual(signedReads, [`staff/${COLLEAGUE.id}.png`])
  })

  it('every storage and database call uses the service key', async () => {
    await call('PUT', '/api/me/avatar', MEMBER.id, { ext: 'png' })
    for (const h of headers) assert.equal(h.get('apikey'), SERVICE_KEY)
  })
})
