import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { clearSignedUrlMemo } from '../data/documents'
import { SERVICE_KEY, answerUsers, call, pgrst, user } from './support/worker'

// Stage 2b: who may upload into and read out of the documents bucket, now that
// the browser gets a URL signed by the Worker instead of using its own session.

const APPLICANT = user('applicant')
const OTHER_APPLICANT = user('applicant')
const MEMBER = user('member')
const INACTIVE_MEMBER = user('member', false)
const ADMIN = user('admin')
const USERS = [APPLICANT, OTHER_APPLICANT, MEMBER, INACTIVE_MEMBER, ADMIN]

const APP_ID = crypto.randomUUID()
const OTHER_APP_ID = crypto.randomUUID()

const OPEN = new Date(Date.now() + 86_400_000).toISOString()
const CLOSED = new Date(Date.now() - 86_400_000).toISOString()

let cycle: { current_stage: string; applications_close_at: string }
let apps: Record<string, { id: string; applicant_id: string | null; status?: string }>
let docs: { kind: string; storage_path: string; application_id: string }[]
let uploadsSigned: string[]
let readsSigned: string[]
let headers: Headers[]
let mints: number
let removed: string[]

const realFetch = globalThis.fetch

function installStub() {
  uploadsSigned = []
  readsSigned = []
  headers = []
  mints = 0
  removed = []
  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method || 'GET').toUpperCase()
    headers.push(new Headers(init?.headers))

    const upload = url.match(/\/storage\/v1\/object\/upload\/sign\/documents\/(.+)$/)
    if (upload && method === 'POST') {
      const path = decodeURIComponent(upload[1])
      uploadsSigned.push(path)
      return Response.json({ url: `/object/upload/sign/documents/${path}?token=tok-${path}` })
    }
    if (url.endsWith('/storage/v1/object/sign/documents') && method === 'POST') {
      const { paths } = JSON.parse(init!.body as string) as { paths: string[] }
      readsSigned.push(...paths)
      // A fresh token per mint, like the real thing. That is what makes a
      // memoized URL distinguishable from a re-signed one: the browser caches
      // by full URL, so the token changing is the whole problem.
      return Response.json(
        paths.map((path) => ({ path, signedURL: `/object/sign/documents/${path}?token=r${++mints}`, error: null })),
      )
    }
    if (url.endsWith('/storage/v1/object/documents') && method === 'DELETE') {
      removed.push(...JSON.parse(init!.body as string).prefixes)
      return Response.json([])
    }
    if (url.includes('/rest/v1/users')) return answerUsers(url, init, USERS)
    if (url.includes('/rest/v1/applications')) {
      const id = new URL(url).searchParams.get('id')?.replace(/^eq\./, '')
      const app = id ? apps[id] : undefined
      return pgrst(init, app ? { ...app, cycle } : null)
    }
    if (url.includes('/rest/v1/documents')) {
      const filter = new URL(url).searchParams.get('storage_path') ?? ''
      const wanted = filter.replace(/^in\.\(|\)$/g, '').split(',').map((p) => p.replace(/^"|"$/g, ''))
      const rows = docs
        .filter((d) => wanted.includes(d.storage_path))
        .map((d) => ({ kind: d.kind, storage_path: d.storage_path, application: apps[d.application_id] ? { ...apps[d.application_id], cycle } : null }))
      return Response.json(rows)
    }
    throw new Error(`unexpected fetch in test: ${method} ${url}`)
  }) as typeof fetch
}

const uploadUrl = (who: string | null, body: unknown) => call('POST', '/api/documents/upload-url', who, body)
const signedUrlMap = async (who: string, paths: string[]) => {
  const res = await call('POST', '/api/documents/signed-urls', who, { paths })
  assert.equal(res.status, 200)
  return (await res.json()) as Record<string, string>
}
const signedUrls = async (who: string, paths: string[]) =>
  Object.keys(await signedUrlMap(who, paths)).sort()

describe('POST /api/documents/upload-url', () => {
  beforeEach(() => {
    clearActorCache()
    clearSignedUrlMemo()
    cycle = { current_stage: 'application', applications_close_at: OPEN }
    apps = { [APP_ID]: { id: APP_ID, applicant_id: APPLICANT.id } }
    docs = []
    installStub()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('401 without a token', async () => {
    assert.equal((await uploadUrl(null, { kind: 'resume', ext: 'pdf' })).status, 401)
  })

  it('a withdrawn applicant cannot replace a file: 409; an admin still can', async () => {
    apps[APP_ID].status = 'withdrawn'
    const body = { kind: 'resume', ext: 'pdf', application_id: APP_ID }
    assert.equal((await uploadUrl(APPLICANT.id, body)).status, 409)
    assert.deepEqual(uploadsSigned, [])
    assert.equal((await uploadUrl(ADMIN.id, body)).status, 200)
  })

  it('before the application exists, the file is a draft in the caller\'s own folder', async () => {
    const res = await uploadUrl(APPLICANT.id, { kind: 'headshot', ext: 'PNG' })
    const body = (await res.json()) as { path: string; token: string; signed_url: string }
    assert.equal(body.path, `${APPLICANT.id}/draft-headshot.png`)
    assert.equal(body.token, `tok-${APPLICANT.id}/draft-headshot.png`)
    assert.deepEqual(uploadsSigned, [`${APPLICANT.id}/draft-headshot.png`, `${APPLICANT.id}/draft-headshot-thumb.jpg`])
  })

  it('a headshot also gets a thumbnail upload, and the old thumbnail goes first', async () => {
    const res = await uploadUrl(APPLICANT.id, { kind: 'headshot', ext: 'jpg', application_id: APP_ID })
    const path = `${APP_ID}/headshot-thumb.jpg`
    assert.deepEqual(((await res.json()) as { thumb: unknown }).thumb, { path, token: `tok-${path}` })
    assert.deepEqual(removed, [path])

    const resume = await uploadUrl(APPLICANT.id, { kind: 'resume', ext: 'pdf', application_id: APP_ID })
    assert.equal(((await resume.json()) as { thumb?: unknown }).thumb, undefined)
    assert.deepEqual(removed, [path])
  })

  it('the path is chosen by the Worker, never by the request', async () => {
    const res = await uploadUrl(APPLICANT.id, { kind: 'resume', ext: 'pdf', path: `${OTHER_APP_ID}/resume.pdf` })
    assert.equal(((await res.json()) as { path: string }).path, `${APPLICANT.id}/draft-resume.pdf`)
  })

  it('nobody can upload over a file recorded in their own folder, by any request', async () => {
    // How applications from before drafts were recorded.
    docs = [{ kind: 'resume', storage_path: `${APPLICANT.id}/resume.pdf`, application_id: APP_ID }]
    cycle.applications_close_at = CLOSED
    for (const extra of [{}, { application_id: APP_ID }, { application_id: APPLICANT.id }]) {
      await uploadUrl(APPLICANT.id, { kind: 'resume', ext: 'pdf', ...extra })
    }
    assert.deepEqual(uploadsSigned, [`${APPLICANT.id}/draft-resume.pdf`])
  })

  it('refuses an extension the kind does not take', async () => {
    for (const [kind, ext] of [['resume', 'png'], ['headshot', 'pdf'], ['name_blocked_resume', 'exe']]) {
      assert.equal((await uploadUrl(APPLICANT.id, { kind, ext })).status, 422, `${kind}.${ext}`)
    }
    assert.deepEqual(uploadsSigned, [])
  })

  it('the applicant uploads into their application\'s folder until the deadline', async () => {
    const res = await uploadUrl(APPLICANT.id, { kind: 'resume', ext: 'pdf', application_id: APP_ID })
    assert.equal(((await res.json()) as { path: string }).path, `${APP_ID}/resume.pdf`)

    cycle.applications_close_at = CLOSED
    const late = await uploadUrl(APPLICANT.id, { kind: 'resume', ext: 'pdf', application_id: APP_ID })
    assert.equal(late.status, 403)
    assert.deepEqual(uploadsSigned, [`${APP_ID}/resume.pdf`])
  })

  it('another applicant gets 404, a member 403, an admin any time', async () => {
    cycle.applications_close_at = CLOSED
    const body = { kind: 'resume', ext: 'pdf', application_id: APP_ID }
    assert.equal((await uploadUrl(OTHER_APPLICANT.id, body)).status, 404)
    assert.equal((await uploadUrl(MEMBER.id, body)).status, 403)
    assert.equal((await uploadUrl(ADMIN.id, body)).status, 200)
    assert.deepEqual(uploadsSigned, [`${APP_ID}/resume.pdf`])
  })
})

describe('POST /api/documents/signed-urls', () => {
  const blind = `${APP_ID}/name_blocked_resume.pdf`
  const resume = `${APP_ID}/resume.pdf`
  const headshot = `${APP_ID}/headshot.jpg`
  const strayed = `${OTHER_APP_ID}/resume.pdf`

  beforeEach(() => {
    clearActorCache()
    clearSignedUrlMemo()
    cycle = { current_stage: 'application', applications_close_at: OPEN }
    apps = {
      [APP_ID]: { id: APP_ID, applicant_id: APPLICANT.id },
      [OTHER_APP_ID]: { id: OTHER_APP_ID, applicant_id: OTHER_APPLICANT.id },
    }
    docs = [
      { kind: 'name_blocked_resume', storage_path: blind, application_id: APP_ID },
      { kind: 'resume', storage_path: resume, application_id: APP_ID },
      { kind: 'headshot', storage_path: headshot, application_id: APP_ID },
      { kind: 'resume', storage_path: strayed, application_id: OTHER_APP_ID },
    ]
    installStub()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('an applicant opens their own documents and their own upload folder, nobody else\'s', async () => {
    const draft = `${APPLICANT.id}/draft-resume.pdf`
    assert.deepEqual(await signedUrls(APPLICANT.id, [draft]), [draft])
    assert.deepEqual(await signedUrls(OTHER_APPLICANT.id, [draft]), [])
    const own = `${APPLICANT.id}/resume.pdf`
    assert.deepEqual(await signedUrls(APPLICANT.id, [blind, resume, headshot, own, strayed]), [own, headshot, blind, resume].sort())
    assert.deepEqual(await signedUrls(OTHER_APPLICANT.id, [blind, resume, headshot, `${APPLICANT.id}/resume.pdf`]), [])
  })

  it('"their own folder" means exactly one file in it, not a path that walks out', async () => {
    for (const path of [
      `${APPLICANT.id}/../${OTHER_APPLICANT.id}/resume.pdf`,
      `${APPLICANT.id}/sub/resume.pdf`,
      `${APPLICANT.id}x/resume.pdf`,
      `${APPLICANT.id}/notes.txt`,
    ]) {
      assert.deepEqual(await signedUrls(APPLICANT.id, [path]), [], path)
    }
    assert.deepEqual(readsSigned, [])
  })

  it('during the resume round a member opens the blind resume and headshot, not the named resume', async () => {
    assert.deepEqual(await signedUrls(MEMBER.id, [blind, resume, headshot]), [blind, headshot].sort())
  })

  it('from coffee chat on a member opens the named resume too', async () => {
    cycle.current_stage = 'coffee_chat'
    assert.deepEqual(await signedUrls(MEMBER.id, [blind, resume, headshot]), [blind, resume, headshot].sort())
  })

  it('a deactivated member opens nothing', async () => {
    cycle.current_stage = 'coffee_chat'
    assert.deepEqual(await signedUrls(INACTIVE_MEMBER.id, [blind, resume, headshot]), [])
    assert.deepEqual(readsSigned, [])
  })

  it('admins open anything', async () => {
    assert.deepEqual(await signedUrls(ADMIN.id, [resume, `${crypto.randomUUID()}/resume.pdf`]).then((k) => k.length), 2)
  })

  it('a row pointing outside its own application\'s folders lends out nothing, even to its owner', async () => {
    // Written before paths were validated: the applicant's own row names the
    // other applicant's named resume.
    docs = [{ kind: 'resume', storage_path: strayed, application_id: APP_ID }]
    assert.deepEqual(await signedUrls(APPLICANT.id, [strayed]), [])
    cycle.current_stage = 'coffee_chat'
    docs.push({ kind: 'name_blocked_resume', storage_path: `${OTHER_APP_ID}/resume.pdf`, application_id: APP_ID })
    assert.deepEqual(await signedUrls(MEMBER.id, [strayed]), [])
  })

  it('every database and storage call uses the service key', async () => {
    await signedUrls(MEMBER.id, [blind])
    await uploadUrl(APPLICANT.id, { kind: 'resume', ext: 'pdf' })
    for (const h of headers) assert.equal(h.get('apikey'), SERVICE_KEY)
  })

  /**
   * Signing used to mint a new token per call, so the URL changed on every
   * request and the browser re-downloaded bytes it already held. These pin the
   * memo that fixes it (data/documents.ts) — and, more importantly, pin that it
   * is only ever a cache of URL STRINGS, never of who may have one.
   */
  describe('the signed-URL memo', () => {
    it('hands back the same URL rather than minting a second one', async () => {
      const first = await signedUrlMap(ADMIN.id, [resume])
      const second = await signedUrlMap(ADMIN.id, [resume])

      // Byte-identical, which is what lets the browser serve from its cache.
      assert.equal(second[resume], first[resume])
      // And nothing was asked of Storage the second time.
      assert.deepEqual(readsSigned, [resume])
      assert.equal(mints, 1)
    })

    it('signs only the paths it is missing, not the whole batch again', async () => {
      await signedUrlMap(ADMIN.id, [resume])
      readsSigned.length = 0

      const both = await signedUrlMap(ADMIN.id, [resume, headshot])
      assert.deepEqual(readsSigned, [headshot])
      assert.ok(both[resume] && both[headshot])
    })

    it('is never a substitute for authorization', async () => {
      // An admin primes every path; authorization still runs per request, so
      // the applicant who owns none of them gets none of them back.
      const primed = await signedUrlMap(ADMIN.id, [blind, resume, headshot, strayed])
      assert.equal(Object.keys(primed).length, 4)

      // Exactly what authorization allows and nothing more: `strayed` is this
      // applicant's own resume, the other three belong to APP_ID.
      assert.deepEqual(await signedUrls(OTHER_APPLICANT.id, [blind, resume, headshot, strayed]), [strayed])
      // During the resume round a member still may not open the named resume,
      // memo or no memo.
      assert.deepEqual(await signedUrls(MEMBER.id, [blind, resume, headshot]), [blind, headshot].sort())
    })

    it('forgets a path when an upload is about to overwrite it', async () => {
      const own = `${APPLICANT.id}/draft-resume.pdf`
      const before = await signedUrlMap(APPLICANT.id, [own])

      // The upload upserts, so the bytes behind `own` are about to change and
      // the URL we were handing out points at the old ones.
      assert.equal((await uploadUrl(APPLICANT.id, { kind: 'resume', ext: 'pdf' })).status, 200)

      const after = await signedUrlMap(APPLICANT.id, [own])
      assert.notEqual(after[own], before[own])
      assert.equal(mints, 2)
    })
  })
})
