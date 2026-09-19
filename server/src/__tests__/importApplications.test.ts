import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { app } from '../index'
import { clearActorCache } from '../authz/actor'
import { eqFilter } from './support/worker'
import { deriveStanding } from '../data/intake'

const JWT_SECRET = 'super-secret-jwt-key-for-test-suite-only-12345'

const ENV = {
  SUPABASE_URL: 'https://stub.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
  SUPABASE_ANON_KEY: 'anon-key',
  GOOGLE_CLIENT_ID: 'client-id',
  GOOGLE_CLIENT_SECRET: 'client-secret',
  GOOGLE_REFRESH_TOKEN: 'refresh-token',
  SUPABASE_JWT_SECRET: JWT_SECRET,
  ALLOWED_ORIGINS: '',
}

function makeToken(user: { id: string; email: string; role?: string }): string {
  const header = { alg: 'HS256', typ: 'JWT' }
  const b64 = (obj: any) => Buffer.from(JSON.stringify(obj)).toString('base64url')
  const h = b64(header)
  const p = b64({
    aud: 'authenticated',
    sub: user.id,
    email: user.email,
    role: user.role ?? 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 3600,
  })
  const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${h}.${p}`).digest('base64url')
  return `${h}.${p}.${sig}`
}

const ADMIN_USER = { id: crypto.randomUUID(), email: 'admin@ucla.edu' }
const MEMBER_USER = { id: crypto.randomUUID(), email: 'member@ucla.edu' }

const CYCLE_ID = crypto.randomUUID()
const ACTIVE_CYCLE = {
  id: CYCLE_ID,
  season: 'fall',
  year: 2026,
}

interface Captured {
  applications: any[]
  applicationsUpdated: any[]
  documents: any[]
  responses: any[]
  events: any[]
  enqueued: any[]
}

let captured: Captured
const realFetch = globalThis.fetch

function queueStub(fail = false) {
  const batchCalls: any[][] = []
  return {
    batchCalls,
    sendBatch: async (messages: { body: unknown }[]) => {
      if (fail) throw new Error('queue unavailable')
      batchCalls.push(messages)
      captured.enqueued.push(...messages.map((m) => m.body))
    },
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function installStub(options: { existingApps?: any[]; userRole?: string; cycleFound?: boolean } = {}) {
  captured = {
    applications: [],
    applicationsUpdated: [],
    documents: [],
    responses: [],
    events: [],
    enqueued: [],
  }

  const role = options.userRole ?? 'admin'
  const existingApps = options.existingApps ?? []
  const cycleFound = options.cycleFound ?? true

  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method || 'GET').toUpperCase()
    const body = init?.body ? JSON.parse(init.body as string) : undefined

    // The actor lookup (authz/actor): the caller's role and active flag.
    if (url.includes('/rest/v1/users?select=id%2Crole%2Cis_active')) {
      return json({ id: eqFilter(url, 'id'), role, is_active: true })
    }

    // User lookup by UCLA UID or email
    if (url.includes('/rest/v1/users?select=id')) {
      return json({ code: 'PGRST116', message: 'no rows' }, 406)
    }

    // Cycle check
    if (url.includes('/rest/v1/cycles')) {
      // maybeSingle() asks for a plain array; PostgREST answers a miss with [].
      if (!cycleFound) return json([])
      return json(ACTIVE_CYCLE)
    }

    // Existing applications check
    if (url.includes('/rest/v1/applications?select=id%2Cucla_uid%2Cemail') || url.includes('/rest/v1/applications?select=id,ucla_uid,email')) {
      return json(existingApps)
    }

    // Application writes. The import route sends one bulk upsert (POST with
    // on_conflict=id) covering both new and overwritten rows, so unwrap the
    // array and record each row individually.
    if (url.includes('/rest/v1/applications')) {
      if (method === 'POST') {
        const rows = Array.isArray(body) ? body : [body]
        for (const row of rows) captured.applications.push(row)
        return json(rows.map((row: any) => ({ id: row.id })))
      }
      if (method === 'PATCH') {
        captured.applicationsUpdated.push(body)
        return json({ id: 'app-updated-1' })
      }
      return json([])
    }

    // Documents upsert
    if (url.includes('/rest/v1/documents')) {
      if (method === 'POST') {
        captured.documents.push(...(Array.isArray(body) ? body : [body]))
      }
      return json([])
    }

    // Application responses upsert
    if (url.includes('/rest/v1/application_responses')) {
      if (method === 'POST') {
        captured.responses.push(...(Array.isArray(body) ? body : [body]))
      }
      return json([])
    }

    // Application events insert
    if (url.includes('/rest/v1/application_events')) {
      if (method === 'POST') {
        captured.events.push(body)
      }
      return json([])
    }

    return json([])
  }) as typeof fetch
}

const VALID_ROW = {
  ucla_uid: '123456789',
  first_name: 'Jane',
  last_name: 'Bruin',
  email: 'jane@ucla.edu',
  grad_year: 2028,
  majors: 'Business Economics',
  gpa: 3.9,
  resume_url: 'https://drive.google.com/file/d/1A2B3C4D_resume/view',
  name_blocked_resume_url: 'https://drive.google.com/file/d/1A2B3C4D_blind/view',
  responses: {
    'q-1': 'I want to solve high-impact strategy problems.',
  },
}

describe('POST /api/applications/import — rows with no UCLA UID', () => {
  beforeEach(() => {
    clearActorCache()
    installStub()
  })

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  function importRows(rows: unknown[]) {
    return app.request(
      '/api/applications/import',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${makeToken(ADMIN_USER)}`,
        },
        body: JSON.stringify({ cycle_id: CYCLE_ID, overwrite: false, rows }),
      },
      { ...ENV, DOC_SYNC: queueStub() },
    )
  }

  it('imports every UID-less row instead of calling them duplicates of each other', async () => {
    // The batch dedupe Set once took a blank UID as a value, so the second such
    // row matched the first and every row after it was skipped — a whole cohort
    // dropped under a message saying they were duplicates.
    const rows = ['a', 'b', 'c'].map((n) => ({
      ...VALID_ROW,
      ucla_uid: '',
      email: `${n}@ucla.edu`,
    }))
    const res = await importRows(rows)

    assert.equal(res.status, 200)
    const data = (await res.json()) as any
    assert.equal(data.created, 3, 'all three rows created')
    assert.equal(data.skipped, 0)
    assert.deepEqual(data.errors, [])
    assert.equal(captured.applications.length, 3)
  })

  it('stores a blank UID as null, never an empty string', async () => {
    await importRows([{ ...VALID_ROW, ucla_uid: '' }])
    assert.equal(captured.applications[0].ucla_uid, null)
  })

  it('accepts a row that omits ucla_uid entirely', async () => {
    const { ucla_uid: _omit, ...noUid } = VALID_ROW
    const res = await importRows([noUid])
    assert.equal(res.status, 200)
    assert.equal(captured.applications[0].ucla_uid, null)
  })

  it('still rejects a malformed UID rather than nulling it', async () => {
    // A blank UID is absence, but a malformed one is a mistake and must not be
    // quietly coerced to null. The row is refused; the request is not.
    const res = await importRows([{ ...VALID_ROW, ucla_uid: '12345' }])
    assert.equal(res.status, 200)
    const data = (await res.json()) as any
    assert.equal(data.rejected, 1)
    assert.equal(data.rows[0].issues[0].code, 'bad_uid')
    assert.equal(captured.applications.length, 0)
  })

  it('still catches a genuine duplicate UID within the batch', async () => {
    const res = await importRows([
      { ...VALID_ROW, email: 'one@ucla.edu' },
      { ...VALID_ROW, email: 'two@ucla.edu' },
    ])
    const data = (await res.json()) as any
    assert.equal(data.created, 1)
    assert.equal(data.skipped, 1)
    assert.match(data.errors[0].message, /Duplicate UCLA UID/)
    assert.deepEqual(data.rows.map((r: any) => r.status), ['created', 'skipped'])
    assert.equal(data.rows[1].issues[0].code, 'duplicate_in_file')
  })

  it('imports the good rows of a batch and reports the bad one against its spreadsheet row', async () => {
    const res = await importRows([
      { ...VALID_ROW, email: 'a@ucla.edu', ucla_uid: '111111111', source_row: 2 },
      { ...VALID_ROW, email: 'not-an-email', ucla_uid: '222222222', source_row: 4 },
      { ...VALID_ROW, email: 'c@ucla.edu', ucla_uid: '333333333', source_row: 5 },
    ])
    assert.equal(res.status, 200)
    const data = (await res.json()) as any
    assert.equal(data.created, 2)
    assert.equal(data.rejected, 1)
    assert.equal(data.ok, false)
    assert.deepEqual(data.rows.map((r: any) => [r.row, r.status]), [[2, 'created'], [4, 'rejected'], [5, 'created']])
    assert.equal(data.rows[1].issues[0].code, 'bad_email')
    assert.equal(data.rows[1].email, 'not-an-email')
    assert.deepEqual(data.errors.map((e: any) => e.row), [4])
    assert.equal(captured.applications.length, 2)
    assert.equal('source_row' in captured.applications[0], false, 'source_row is never written')
  })

  it('numbers rows by position when the client sends no source_row', async () => {
    const res = await importRows([{ ...VALID_ROW }, { ...VALID_ROW, first_name: '' }])
    const data = (await res.json()) as any
    assert.deepEqual(data.rows.map((r: any) => r.row), [1, 2])
    assert.equal(data.rows[1].issues[0].code, 'missing_field')
  })

  it('still dedupes UID-less rows by email', async () => {
    const res = await importRows([
      { ...VALID_ROW, ucla_uid: '', email: 'same@ucla.edu' },
      { ...VALID_ROW, ucla_uid: '', email: 'same@ucla.edu' },
    ])
    const data = (await res.json()) as any
    assert.equal(data.created, 1)
    assert.equal(data.skipped, 1)
    assert.match(data.errors[0].message, /Duplicate email/)
  })
})

describe('POST /api/applications/import', () => {
  beforeEach(() => {
    clearActorCache()
    installStub()
  })

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('rejects unauthenticated requests with 401', async () => {
    const res = await app.request(
      '/api/applications/import',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cycle_id: CYCLE_ID, rows: [VALID_ROW] }),
      },
      ENV,
    )
    assert.equal(res.status, 401)
  })

  it('rejects non-admin requests with 403', async () => {
    installStub({ userRole: 'member' })
    const token = makeToken(MEMBER_USER)
    const res = await app.request(
      '/api/applications/import',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ cycle_id: CYCLE_ID, rows: [VALID_ROW] }),
      },
      ENV,
    )
    assert.equal(res.status, 403)
  })

  it('rejects a row missing its required documents, reporting the field', async () => {
    const token = makeToken(ADMIN_USER)
    const invalidRow = { ...VALID_ROW, resume_url: '' }
    const res = await app.request(
      '/api/applications/import',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ cycle_id: CYCLE_ID, rows: [invalidRow] }),
      },
      ENV,
    )
    assert.equal(res.status, 200)
    const body = await res.json() as any
    assert.equal(body.rejected, 1)
    assert.deepEqual(body.rows[0].issues, [
      { code: 'missing_field', field: 'resume_url', message: 'resume_url: Resume link is required' },
    ])
    assert.equal(captured.applications.length, 0)
  })

  it('refuses a request with no rows or a bad cycle id as a whole, with 422', async () => {
    const token = makeToken(ADMIN_USER)
    for (const body of [{ cycle_id: CYCLE_ID, rows: [] }, { cycle_id: 'nope', rows: [VALID_ROW] }]) {
      const res = await app.request(
        '/api/applications/import',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify(body),
        },
        ENV,
      )
      assert.equal(res.status, 422)
    }
  })

  it('rejects a row with an 8-digit UCLA UID', async () => {
    const token = makeToken(ADMIN_USER)
    const invalidRow = { ...VALID_ROW, ucla_uid: '12345678' }
    const res = await app.request(
      '/api/applications/import',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ cycle_id: CYCLE_ID, rows: [invalidRow] }),
      },
      ENV,
    )
    assert.equal(res.status, 200)
    assert.equal(((await res.json()) as any).rows[0].issues[0].code, 'bad_uid')
  })

  it('imports the rows but enqueues nothing while the Drive secrets are unset', async () => {
    const token = makeToken(ADMIN_USER)
    const queue = queueStub()
    const res = await app.request(
      '/api/applications/import',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ cycle_id: CYCLE_ID, overwrite: false, rows: [VALID_ROW] }),
      },
      { ...ENV, DOC_SYNC: queue, ...{ GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', GOOGLE_REFRESH_TOKEN: '' } },
    )
    assert.equal(res.status, 200)
    const data = await res.json() as any
    assert.equal(data.created, 1)
    // The modal reports what was actually queued, not what would have been.
    assert.equal(data.enqueued_documents, 0)
    assert.equal(captured.enqueued.length, 0)
    assert.ok(captured.documents.every((d) => d.sync_status === 'pending'))
  })

  it('successfully imports valid row, derives standing/gpa_type, and enqueues DOC_SYNC', async () => {
    const token = makeToken(ADMIN_USER)
    const queue = queueStub()
    const res = await app.request(
      '/api/applications/import',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          cycle_id: CYCLE_ID,
          overwrite: false,
          rows: [VALID_ROW],
        }),
      },
      { ...ENV, DOC_SYNC: queue },
    )

    assert.equal(res.status, 200)
    const data = await res.json() as any
    assert.equal(data.ok, true)
    assert.equal(data.total, 1)
    assert.equal(data.created, 1)
    assert.equal(data.updated, 0)
    assert.equal(data.skipped, 0)
    assert.equal(data.enqueued_documents, 2)

    // Check application insert
    assert.equal(captured.applications.length, 1)
    const appRow = captured.applications[0]
    assert.equal(appRow.ucla_uid, '123456789')
    assert.equal(appRow.email, 'jane@ucla.edu')
    assert.equal(appRow.standing, 'junior')
    // A new row takes stage/status from the column defaults; the importer never
    // sends them, so an overwrite cannot reset an advanced candidate.
    assert.equal('stage' in appRow, false)
    assert.equal('status' in appRow, false)

    // Check documents upsert
    assert.equal(captured.documents.length, 2)
    const resumeDoc = captured.documents.find((d) => d.kind === 'resume')
    const blindDoc = captured.documents.find((d) => d.kind === 'name_blocked_resume')
    assert.equal(resumeDoc.source_file_id, '1A2B3C4D_resume')
    assert.equal(resumeDoc.sync_status, 'pending')
    assert.equal(blindDoc.source_file_id, '1A2B3C4D_blind')
    assert.equal(blindDoc.sync_status, 'pending')

    // Check queue messages. The route pre-generates the application id so it
    // can link children in one bulk write, so the queue carries that id rather
    // than one echoed back by the insert.
    assert.equal(captured.enqueued.length, 2)
    assert.deepEqual(captured.enqueued, [
      { application_id: appRow.id, kind: 'resume' },
      { application_id: appRow.id, kind: 'name_blocked_resume' },
    ])

    // Check responses upsert
    assert.equal(captured.responses.length, 1)
    assert.equal(captured.responses[0].question_id, 'q-1')
    assert.equal(captured.responses[0].answer, 'I want to solve high-impact strategy problems.')
  })

  it('skips existing applications when overwrite is false', async () => {
    installStub({
      existingApps: [{ id: 'existing-app-1', ucla_uid: '123456789', email: 'jane@ucla.edu' }],
    })
    const token = makeToken(ADMIN_USER)
    const res = await app.request(
      '/api/applications/import',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          cycle_id: CYCLE_ID,
          overwrite: false,
          rows: [VALID_ROW],
        }),
      },
      ENV,
    )

    assert.equal(res.status, 200)
    const data = await res.json() as any
    assert.equal(data.total, 1)
    assert.equal(data.created, 0)
    assert.equal(data.updated, 0)
    assert.equal(data.skipped, 1)
    assert.equal(captured.applications.length, 0)
    // A skip says why, so the admin isn't left guessing which rows went nowhere.
    assert.equal(data.rows[0].status, 'skipped')
    assert.equal(data.rows[0].issues[0].code, 'already_in_cycle')
  })

  it('updates existing application when overwrite is true', async () => {
    installStub({
      existingApps: [{ id: 'existing-app-1', ucla_uid: '123456789', email: 'jane@ucla.edu' }],
    })
    const token = makeToken(ADMIN_USER)
    const res = await app.request(
      '/api/applications/import',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          cycle_id: CYCLE_ID,
          overwrite: true,
          rows: [{ ...VALID_ROW, gpa: 4.0 }],
        }),
      },
      ENV,
    )

    assert.equal(res.status, 200)
    const data = await res.json() as any
    assert.equal(data.total, 1)
    assert.equal(data.created, 0)
    assert.equal(data.updated, 1)
    assert.equal(data.skipped, 0)
    // The overwrite path reuses the existing application's id in the bulk
    // upsert rather than issuing a PATCH, so assert it updates in place
    // instead of creating a second row.
    assert.equal(captured.applications.length, 1)
    assert.equal(captured.applications[0].id, 'existing-app-1')
    assert.equal(captured.applications[0].gpa, 4.0)
  })

  it('an overwrite leaves stage/status alone and keeps the linked account', async () => {
    // An advanced candidate whose account is linked, re-imported with no
    // matching user in this batch. Under the service key the stage trigger no
    // longer refuses the write, so the payload itself must not carry a reset.
    installStub({
      existingApps: [{
        id: 'existing-app-1',
        ucla_uid: '123456789',
        email: 'jane@ucla.edu',
        applicant_id: 'linked-user-1',
      }],
    })
    const token = makeToken(ADMIN_USER)
    const res = await app.request(
      '/api/applications/import',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ cycle_id: CYCLE_ID, overwrite: true, rows: [VALID_ROW] }),
      },
      ENV,
    )

    assert.equal(res.status, 200)
    const row = captured.applications[0]
    assert.equal('stage' in row, false)
    assert.equal('status' in row, false)
    assert.equal(row.applicant_id, 'linked-user-1')

    const events = captured.events.flat()
    assert.equal(events.length, 1)
    assert.equal(events[0].to_stage, null)
    assert.equal(events[0].to_status, null)
  })

  it('marks non-Drive links as failed with readable error and does not queue them', async () => {
    const token = makeToken(ADMIN_USER)
    const queue = queueStub()
    const nonDriveRow = {
      ...VALID_ROW,
      resume_url: 'https://dropbox.com/s/12345/resume.pdf',
    }
    const res = await app.request(
      '/api/applications/import',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          cycle_id: CYCLE_ID,
          overwrite: false,
          rows: [nonDriveRow],
        }),
      },
      { ...ENV, DOC_SYNC: queue },
    )

    assert.equal(res.status, 200)
    const resumeDoc = captured.documents.find((d) => d.kind === 'resume')
    assert.equal(resumeDoc.sync_status, 'failed')
    assert.equal(resumeDoc.source_file_id, null)
    assert.match(resumeDoc.sync_error, /Google Drive/)
    // Only name_blocked_resume was a valid Drive link, so only 1 enqueued
    assert.equal(captured.enqueued.length, 1)
    assert.equal(captured.enqueued[0].kind, 'name_blocked_resume')
  })

  it('rejects with 404 when target cycle is not found', async () => {
    installStub({ cycleFound: false })
    const token = makeToken(ADMIN_USER)
    const res = await app.request(
      '/api/applications/import',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          cycle_id: crypto.randomUUID(),
          overwrite: false,
          rows: [VALID_ROW],
        }),
      },
      ENV,
    )

    // Errors now come back as { detail } like every other route, which is the
    // field the client's api helper reads; { ok, error } only ever showed the
    // admin "404 Not Found".
    assert.equal(res.status, 404)
    assert.deepEqual(await res.json(), { detail: 'Cycle not found' })
  })

  it('skips duplicate applicants within the same spreadsheet batch and reports descriptive errors', async () => {
    const token = makeToken(ADMIN_USER)
    const duplicateBatch = [
      VALID_ROW,
      { ...VALID_ROW, first_name: 'Second Jane' },
    ]
    const res = await app.request(
      '/api/applications/import',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          cycle_id: CYCLE_ID,
          overwrite: false,
          rows: duplicateBatch,
        }),
      },
      ENV,
    )

    assert.equal(res.status, 200)
    const data = await res.json() as any
    assert.equal(data.total, 2)
    assert.equal(data.created, 1)
    assert.equal(data.skipped, 1)
    assert.equal(data.errors.length, 1)
    assert.match(data.errors[0].message, /Duplicate UCLA UID within spreadsheet batch/)
  })

  it('chunks queue messages into batches of 100 when handling large imports', async () => {
    const token = makeToken(ADMIN_USER)
    const queue = queueStub()

    // 60 applicants with resume + blind resume = 120 messages total -> should chunk into 100 + 20
    const largeRows = Array.from({ length: 60 }, (_, i) => ({
      ...VALID_ROW,
      ucla_uid: String(100000000 + i),
      email: `candidate_${i}@ucla.edu`,
      resume_url: `https://drive.google.com/file/d/res_${i}/view`,
      name_blocked_resume_url: `https://drive.google.com/file/d/blind_${i}/view`,
    }))

    const res = await app.request(
      '/api/applications/import',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          cycle_id: CYCLE_ID,
          overwrite: false,
          rows: largeRows,
        }),
      },
      { ...ENV, DOC_SYNC: queue },
    )

    assert.equal(res.status, 200)
    const data = await res.json() as any
    assert.equal(data.total, 60)
    assert.equal(data.created, 60)
    assert.equal(data.enqueued_documents, 120)
    assert.equal(queue.batchCalls.length, 2)
    assert.equal(queue.batchCalls[0].length, 100)
    assert.equal(queue.batchCalls[1].length, 20)
  })
})

describe('deriveStanding', () => {
  // Standing is years of college finished, so it follows the academic year the
  // cycle sits in: fall opens it, winter and spring close it.
  const standings = (season: string, year: number) =>
    [year, year + 1, year + 2, year + 3, year + 4].map((g) => deriveStanding(g, { season, year }))

  it('counts a fall cycle from the academic year it opens', () => {
    // Fall 2026 is 2026-27: the class of 2027 are seniors.
    assert.deepEqual(standings('fall', 2026), ['senior', 'senior', 'junior', 'sophomore', 'freshman'])
  })

  it('counts winter and spring from the academic year they close', () => {
    // Winter 2026 is still 2025-26: the class of 2026 are seniors, and the class
    // of 2029, who started that fall, are freshmen, not sophomores.
    const expected = ['senior', 'junior', 'sophomore', 'freshman', 'freshman']
    assert.deepEqual(standings('winter', 2026), expected)
    assert.deepEqual(standings('spring', 2026), expected)
  })

  it('puts the Winter 2026 class of 2029 in the freshman pool', () => {
    assert.equal(deriveStanding(2029, { season: 'winter', year: 2026 }), 'freshman')
  })

  it('treats anyone past their graduating year as a senior', () => {
    assert.equal(deriveStanding(2024, { season: 'winter', year: 2026 }), 'senior')
  })
})
