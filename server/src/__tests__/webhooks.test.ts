import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../index'

// ---------------------------------------------------------------------------
// The webhook handler builds a Supabase service client and talks to PostgREST
// over fetch. We never hit a real database here: we replace globalThis.fetch
// with a stub that emulates just enough of PostgREST to exercise the handler's
// auth, validation, and derivation logic — and records the writes so we can
// assert on the row the handler *would* have upserted.
//
// This is the worker/route tier: it pins parsing, secret checks, and branching.
// Whether the upsert actually satisfies constraints/RLS is the DB suite's job.
// ---------------------------------------------------------------------------

const ENV = {
  SUPABASE_URL: 'https://stub.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
  SUPABASE_ANON_KEY: 'anon-key',
  ALLOWED_ORIGINS: '',
}

const ACTIVE_CYCLE = {
  id: 'cycle-1',
  name: 'Fall 2025',
  webhook_secret: 'right-secret',
  season: 'fall',
  year: 2025,
}

/** Writes the handler made, captured per test so assertions can inspect them. */
interface Captured {
  applications: any[]
  documents: any[]
  responses: any[]
}

const realFetch = globalThis.fetch
let captured: Captured

/** Did this request ask PostgREST for a single object (`.single()`)? */
function wantsSingle(init?: RequestInit): boolean {
  const h = init?.headers
  const accept = h instanceof Headers ? h.get('Accept') : (h as Record<string, string>)?.['Accept']
  return typeof accept === 'string' && accept.includes('pgrst.object')
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/**
 * Install a fetch stub emulating PostgREST for one active cycle. `cycleSecret`
 * lets a test set what the stored secret is, to drive the mismatch branch.
 */
function installStub(cycleSecret = ACTIVE_CYCLE.webhook_secret) {
  captured = { applications: [], documents: [], responses: [] }

  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method || 'GET').toUpperCase()
    const single = wantsSingle(init)
    const body = init?.body ? JSON.parse(init.body as string) : undefined

    if (url.includes('/rest/v1/cycles')) {
      return json({ ...ACTIVE_CYCLE, webhook_secret: cycleSecret })
    }
    if (url.includes('/rest/v1/users')) {
      // No pre-existing user for this UCLA UID: PostgREST answers .single() with
      // 406/PGRST116, which supabase-js surfaces as data:null (handler ignores).
      return json({ code: 'PGRST116', message: 'no rows' }, 406)
    }
    if (url.includes('/rest/v1/applications')) {
      if (method === 'POST') captured.applications.push(Array.isArray(body) ? body[0] : body)
      return single ? json({ id: 'app-1' }) : json([{ id: 'app-1' }])
    }
    if (url.includes('/rest/v1/documents')) {
      // Documents are upserted as one batch, so capture every row, not just the
      // first — the resume/name-blocked distinction only shows up across rows.
      if (method === 'POST') captured.documents.push(...(Array.isArray(body) ? body : [body]))
      return json([])
    }
    if (url.includes('/rest/v1/application_responses')) {
      if (method === 'POST') captured.responses.push(Array.isArray(body) ? body[0] : body)
      return json([])
    }
    if (url.includes('/rest/v1/questions')) {
      return json([]) // no prompts → no responses in these cases
    }
    return json([])
  }) as typeof fetch
}

/** POST a form payload to the webhook with an optional secret header. */
function post(payload: unknown, secret?: string, rawBody?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (secret !== undefined) headers['x-webhook-secret'] = secret
  return app.request(
    '/api/webhooks/google-form',
    { method: 'POST', headers, body: rawBody ?? JSON.stringify(payload) },
    ENV,
  )
}

const VALID_PAYLOAD = {
  Email: 'applicant@ucla.edu',
  'UCLA ID': '123456789',
  'First name': 'Jo',
  'Last name': 'Bruin',
  'Graduation year': '2027',
  GPA: '3.85',
  Major: 'Economics',
}

describe('POST /api/webhooks/google-form', () => {
  beforeEach(() => installStub())
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('rejects a request with no secret (401)', async () => {
    const res = await post(VALID_PAYLOAD) // no secret header
    assert.equal(res.status, 401)
    assert.equal(captured.applications.length, 0)
  })

  it('rejects a wrong secret (403)', async () => {
    const res = await post(VALID_PAYLOAD, 'wrong-secret')
    assert.equal(res.status, 403)
    assert.equal(captured.applications.length, 0)
  })

  it('rejects a malformed JSON body (400)', async () => {
    const res = await post(undefined, 'right-secret', 'this is not json')
    assert.equal(res.status, 400)
  })

  it('rejects a missing UCLA UID (400)', async () => {
    const { ['UCLA ID']: _omit, ...noUid } = VALID_PAYLOAD
    const res = await post(noUid, 'right-secret')
    assert.equal(res.status, 400)
    assert.equal(captured.applications.length, 0)
  })

  it('rejects a non-9-digit UCLA UID (400)', async () => {
    const res = await post({ ...VALID_PAYLOAD, 'UCLA ID': '12345' }, 'right-secret')
    assert.equal(res.status, 400)
    assert.equal(captured.applications.length, 0)
  })

  it('accepts a valid submission and upserts a normalized application (200)', async () => {
    const res = await post(VALID_PAYLOAD, 'right-secret')
    assert.equal(res.status, 200)

    const bodyJson = (await res.json()) as { ok: boolean; application_id: string }
    assert.equal(bodyJson.ok, true)
    assert.equal(bodyJson.application_id, 'app-1')

    // One application upserted, with fields derived by the fuzzy matcher.
    assert.equal(captured.applications.length, 1)
    const appRow = captured.applications[0]
    assert.equal(appRow.cycle_id, ACTIVE_CYCLE.id)
    assert.equal(appRow.email, 'applicant@ucla.edu')
    assert.equal(appRow.ucla_uid, '123456789')
    assert.equal(appRow.grad_year, 2027)
    assert.equal(appRow.gpa, 3.85)
    // grad 2027 is two years past the 2025 cycle → junior.
    assert.equal(appRow.standing, 'junior')
  })

  it('records File upload answers as Drive files, keeping the two resumes apart', async () => {
    const res = await post(
      {
        ...VALID_PAYLOAD,
        // Deliberately plain-before-blind: every document question title
        // contains "resume", so a matcher that does not consume its match
        // resolves both lookups to whichever key it happens to reach first.
        'file:Resume': 'id-resume',
        'file:Name-blocked resume': 'id-blind',
        'file:Headshot': 'id-headshot',
      },
      'right-secret',
    )
    assert.equal(res.status, 200)

    const byKind = new Map(captured.documents.map((d) => [d.kind, d]))
    assert.equal(byKind.size, 3)
    assert.equal(byKind.get('resume').storage_path, 'https://drive.google.com/file/d/id-resume/view')
    assert.equal(
      byKind.get('name_blocked_resume').storage_path,
      'https://drive.google.com/file/d/id-blind/view',
    )
    assert.equal(byKind.get('headshot').storage_path, 'https://drive.google.com/file/d/id-headshot/view')
  })

  it('keeps the two resumes apart when the blind question comes first', async () => {
    const res = await post(
      {
        ...VALID_PAYLOAD,
        'file:Redacted resume': 'id-blind',
        'file:Resume': 'id-resume',
      },
      'right-secret',
    )
    assert.equal(res.status, 200)

    const byKind = new Map(captured.documents.map((d) => [d.kind, d]))
    assert.equal(byKind.get('resume').storage_path, 'https://drive.google.com/file/d/id-resume/view')
    assert.equal(
      byKind.get('name_blocked_resume').storage_path,
      'https://drive.google.com/file/d/id-blind/view',
    )
  })

  it('still accepts pasted links from text questions', async () => {
    const res = await post(
      {
        ...VALID_PAYLOAD,
        Resume: 'https://drive.google.com/file/d/pasted-resume/view',
        'Name-blocked resume': 'https://drive.google.com/file/d/pasted-blind/view',
      },
      'right-secret',
    )
    assert.equal(res.status, 200)

    const byKind = new Map(captured.documents.map((d) => [d.kind, d]))
    assert.equal(byKind.get('resume').storage_path, 'https://drive.google.com/file/d/pasted-resume/view')
    assert.equal(
      byKind.get('name_blocked_resume').storage_path,
      'https://drive.google.com/file/d/pasted-blind/view',
    )
  })

  it('ignores a non-URL answer in a text document question', async () => {
    const res = await post({ ...VALID_PAYLOAD, Resume: 'I will email it over' }, 'right-secret')
    assert.equal(res.status, 200)
    assert.equal(captured.documents.length, 0)
  })

  it('does not let a bare file ID leak into a scalar field', async () => {
    // 'file:Major' is not a real question, but it proves findValue skips the
    // file namespace: the scalar matcher must not read a bare Drive ID.
    const { Major: _drop, ...noMajor } = VALID_PAYLOAD
    const res = await post({ ...noMajor, 'file:Major': 'id-not-a-major' }, 'right-secret')
    assert.equal(res.status, 200)
    assert.equal(captured.applications[0].majors, 'Undeclared')
  })

  it('lower-cases the email and reads the secret from ?secret= as well', async () => {
    const res = await app.request(
      '/api/webhooks/google-form?secret=right-secret',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...VALID_PAYLOAD, Email: 'MixedCase@UCLA.edu' }),
      },
      ENV,
    )
    assert.equal(res.status, 200)
    assert.equal(captured.applications[0].email, 'mixedcase@ucla.edu')
  })
})
