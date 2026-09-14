import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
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
let apps: Record<string, { id: string; applicant_id: string | null }>
let docs: { kind: string; storage_path: string; application_id: string }[]
let uploadsSigned: string[]
let readsSigned: string[]
let headers: Headers[]

const realFetch = globalThis.fetch

function installStub() {
  uploadsSigned = []
  readsSigned = []
  headers = []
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
      return Response.json(paths.map((path) => ({ path, signedURL: `/object/sign/documents/${path}?token=r`, error: null })))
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
const signedUrls = async (who: string, paths: string[]) => {
  const res = await call('POST', '/api/documents/signed-urls', who, { paths })
  assert.equal(res.status, 200)
  return Object.keys((await res.json()) as Record<string, string>).sort()
}

describe('POST /api/documents/upload-url', () => {
  beforeEach(() => {
    clearActorCache()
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

  it('before the application exists, the file goes in the caller\'s own folder', async () => {
    const res = await uploadUrl(APPLICANT.id, { kind: 'headshot', ext: 'PNG' })
    const body = (await res.json()) as { path: string; token: string; signed_url: string }
    assert.equal(body.path, `${APPLICANT.id}/headshot.png`)
    assert.equal(body.token, `tok-${APPLICANT.id}/headshot.png`)
    assert.deepEqual(uploadsSigned, [`${APPLICANT.id}/headshot.png`])
  })

  it('the path is chosen by the Worker, never by the request', async () => {
    const res = await uploadUrl(APPLICANT.id, { kind: 'resume', ext: 'pdf', path: `${OTHER_APP_ID}/resume.pdf` })
    assert.equal(((await res.json()) as { path: string }).path, `${APPLICANT.id}/resume.pdf`)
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
})
