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
  GOOGLE_CLIENT_ID: 'client-id',
  GOOGLE_CLIENT_SECRET: 'client-secret',
  GOOGLE_REFRESH_TOKEN: 'refresh-token',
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
  /** Message bodies handed to DOC_SYNC.sendBatch. */
  enqueued: any[]
}

/**
 * Stand-in for the DOC_SYNC queue binding. `fail` drives the branch where the
 * send throws — the webhook must still answer 200, because the documents row is
 * the source of truth and the reconcile sweep re-enqueues it.
 */
function queueStub(fail = false) {
  return {
    sendBatch: async (messages: { body: unknown }[]) => {
      if (fail) throw new Error('queue unavailable')
      captured.enqueued.push(...messages.map((m) => m.body))
    },
  }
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
function installStub(
  cycleSecret = ACTIVE_CYCLE.webhook_secret,
  cycleOverrides: Partial<typeof ACTIVE_CYCLE> = {},
) {
  captured = { applications: [], documents: [], responses: [], enqueued: [] }

  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method || 'GET').toUpperCase()
    const single = wantsSingle(init)
    const body = init?.body ? JSON.parse(init.body as string) : undefined

    if (url.includes('/rest/v1/cycles')) {
      return json({ ...ACTIVE_CYCLE, ...cycleOverrides, webhook_secret: cycleSecret })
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
function post(payload: unknown, secret?: string, rawBody?: string, queue: unknown = queueStub()) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (secret !== undefined) headers['x-webhook-secret'] = secret
  return app.request(
    '/api/webhooks/google-form',
    { method: 'POST', headers, body: rawBody ?? JSON.stringify(payload) },
    { ...ENV, DOC_SYNC: queue },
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

  it('names the missing field and echoes the question titles it did receive', async () => {
    // 'Bruin ID' matches none of the UID keywords, which is the realistic way
    // this fails: the admin worded the question differently. The reply has to
    // say so, or a silently dropped submission is undiagnosable.
    const { ['UCLA ID']: uid, ...rest } = VALID_PAYLOAD
    const res = await post({ ...rest, 'Bruin ID': uid }, 'right-secret')
    assert.equal(res.status, 400)

    const body = (await res.json()) as { error: string; missing: string[]; received_questions: string[] }
    assert.deepEqual(body.missing, ['UCLA UID'])
    assert.match(body.error, /UCLA UID/)
    assert.ok(body.received_questions.includes('Bruin ID'), 'lists the title that was sent')
    assert.equal(captured.applications.length, 0)
  })

  it('reports both fields when neither question matched', async () => {
    const res = await post({ 'Full name': 'Jo Bruin' }, 'right-secret')
    assert.equal(res.status, 400)
    const body = (await res.json()) as { missing: string[] }
    assert.deepEqual(body.missing, ['email', 'UCLA UID'])
  })

  it('names the offending question, not the answer, on a bad UID', async () => {
    const res = await post({ ...VALID_PAYLOAD, 'UCLA ID': '12345' }, 'right-secret')
    const body = (await res.json()) as { error: string; question: string }
    assert.equal(body.question, 'UCLA ID')
    // The answer is a student ID; it must not be echoed back.
    assert.ok(!body.error.includes('12345'), 'does not echo the submitted value')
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

  it('derives standing from the academic year, not the calendar year', async () => {
    // The class of 2029 started in fall 2025 and is midway through its first
    // year when a Winter 2026 cycle opens: freshman. The inline derivation this
    // replaced counted 2029 - 2026 = 3 and called them a sophomore — and
    // standing is what sync_application_cohort_pool turns into `pool`, so the
    // whole cohort was being compared in the wrong bracket.
    installStub(ACTIVE_CYCLE.webhook_secret, { season: 'winter', year: 2026 })
    const res = await post({ ...VALID_PAYLOAD, 'Graduation year': '2029' }, 'right-secret')
    assert.equal(res.status, 200)
    assert.equal(captured.applications[0].standing, 'freshman')
    // Winter, so even a freshman has a college quarter behind them.
    assert.equal(captured.applications[0].gpa_type, 'college')
  })

  it('labels an entering fall freshman as reporting a high school GPA', async () => {
    const res = await post({ ...VALID_PAYLOAD, 'Graduation year': '2029' }, 'right-secret')
    assert.equal(res.status, 200)
    assert.equal(captured.applications[0].standing, 'freshman')
    assert.equal(captured.applications[0].gpa_type, 'high_school')
  })

  it('lets a stated standing win over the derived one', async () => {
    // grad 2027 in the Fall 2025 cycle derives to junior. A form that asked
    // outright is the better source — and 'freshman' in particular had no
    // branch at all before, so this answer used to be discarded.
    const res = await post({ ...VALID_PAYLOAD, 'Year in school': 'Freshman' }, 'right-secret')
    assert.equal(res.status, 200)
    assert.equal(captured.applications[0].standing, 'freshman')
  })

  it('records an out-of-range GPA as not reported, keeping the application', async () => {
    // '38' is '3.8' mistyped. It was once clamped to 4.00, silently making this
    // applicant the top GPA in the pool; then it was refused, which threw away
    // the resume and every essay answer over one field. Now it is null.
    const res = await post({ ...VALID_PAYLOAD, GPA: '38' }, 'right-secret')
    assert.equal(res.status, 200)
    assert.equal(captured.applications.length, 1)
    assert.equal(captured.applications[0].gpa, null)
  })

  it('never lets an unreadable GPA become 0.00', async () => {
    // The whole reason the column is nullable. 0.00 passes its CHECK, so a null
    // coerced anywhere on the way in would be a real and terrible GPA.
    const res = await post({ ...VALID_PAYLOAD, GPA: 'n/a' }, 'right-secret')
    assert.equal(res.status, 200)
    assert.equal(captured.applications[0].gpa, null)
    assert.notEqual(captured.applications[0].gpa, 0)
  })

  it('says why in warnings, echoing the answer so a typo can be told from an "n/a"', async () => {
    const res = await post({ ...VALID_PAYLOAD, GPA: '97/100' }, 'right-secret')
    assert.equal(res.status, 200)
    const body = (await res.json()) as { warnings?: string[] }
    assert.equal(body.warnings?.length, 1)
    assert.match(body.warnings![0], /97\/100/)
    assert.match(body.warnings![0], /not reported/)
  })

  it('carries no warnings when the GPA read cleanly', async () => {
    const res = await post(VALID_PAYLOAD, 'right-secret')
    assert.equal(res.status, 200)
    const body = (await res.json()) as { warnings?: string[] }
    assert.equal('warnings' in body, false)
  })

  it('maps a "how did you hear" answer onto the enum', async () => {
    const res = await post(
      { ...VALID_PAYLOAD, 'How did you hear about The Bruin Group': 'Consulting Connect Showcase' },
      'right-secret',
    )
    assert.equal(res.status, 200)
    assert.deepEqual(captured.applications[0].hear_about, ['tbg_event'])
  })

  it('splits a multi-select answer and keeps every value', async () => {
    const res = await post(
      { ...VALID_PAYLOAD, 'How did you hear about The Bruin Group': 'EAF, Word of Mouth, TBG Instagram/Website' },
      'right-secret',
    )
    assert.equal(res.status, 200)
    assert.deepEqual(captured.applications[0].hear_about.sort(), ['eaf', 'friend', 'social_media'])
  })

  it('folds an unrecognised answer into other rather than sending raw text', async () => {
    // hear_about is an array of a Postgres ENUM: raw text would make PostgREST
    // refuse the whole row and lose the submission, not just the field.
    const res = await post(
      { ...VALID_PAYLOAD, 'How did you hear about The Bruin Group': 'My roommate\'s cousin' },
      'right-secret',
    )
    assert.equal(res.status, 200)
    assert.deepEqual(captured.applications[0].hear_about, ['other'])
  })

  it('omits hear_about entirely when no question matched', async () => {
    // Sending [] would erase a value an admin had set by hand, because the
    // upsert updates a resubmission in place.
    const res = await post(VALID_PAYLOAD, 'right-secret')
    assert.equal(res.status, 200)
    assert.equal('hear_about' in captured.applications[0], false)
  })

  it('accepts a submission no question matched a GPA for', async () => {
    // Forms omits an unanswered question from the response entirely, so a GPA
    // question left blank and a GPA question that does not exist arrive
    // identically. Rejecting on this would reject every blank answer.
    const { GPA: _gpa, ...rest } = VALID_PAYLOAD
    const res = await post(rest, 'right-secret')
    assert.equal(res.status, 200)
    assert.equal(captured.applications.length, 1)
    assert.equal(captured.applications[0].gpa, null)
    const body = (await res.json()) as { warnings?: string[] }
    assert.match(body.warnings![0], /blank|No form question matched GPA/)
  })

  it('a resubmission cannot reset a candidate or unlink their account', async () => {
    // The upsert updates an existing row in place. Under the service key the
    // stage trigger no longer refuses a stage change, so the payload itself must
    // leave stage/status to the column defaults — and, with no user matched,
    // must not overwrite a linked applicant_id with null.
    const res = await post(VALID_PAYLOAD, 'right-secret')
    assert.equal(res.status, 200)
    const appRow = captured.applications[0]
    assert.equal('stage' in appRow, false)
    assert.equal('status' in appRow, false)
    assert.equal('applicant_id' in appRow, false)
  })

  it('records File upload answers as pending imports, keeping the two resumes apart', async () => {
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
    assert.equal(byKind.get('resume').source_file_id, 'id-resume')
    assert.equal(byKind.get('name_blocked_resume').source_file_id, 'id-blind')
    assert.equal(byKind.get('headshot').source_file_id, 'id-headshot')
  })

  it('writes the final bucket path, not a Drive URL, so the storage policy matches', async () => {
    const res = await post({ ...VALID_PAYLOAD, 'file:Resume': 'id-resume' }, 'right-secret')
    assert.equal(res.status, 200)

    const doc = captured.documents[0]
    assert.equal(doc.storage_path, 'app-1/resume.pdf')
    assert.equal(doc.sync_status, 'pending')
    assert.equal(doc.byte_size, null)
  })

  it('stores an information-free filename, never the applicant\'s own', async () => {
    const res = await post(
      { ...VALID_PAYLOAD, 'file:Name-blocked resume': 'id-blind' },
      'right-secret',
    )
    assert.equal(res.status, 200)

    // documents_read lets members select this row, so anything identifying in
    // `filename` would undo the name-blindness migrations 013/014 enforce.
    assert.equal(captured.documents[0].filename, 'name_blocked_resume.pdf')
  })

  it('enqueues one message per importable document', async () => {
    const res = await post(
      {
        ...VALID_PAYLOAD,
        'file:Resume': 'id-resume',
        'file:Name-blocked resume': 'id-blind',
      },
      'right-secret',
    )
    assert.equal(res.status, 200)

    assert.equal(captured.enqueued.length, 2)
    assert.deepEqual(
      captured.enqueued.map((m) => m.kind).sort(),
      ['name_blocked_resume', 'resume'],
    )
    assert.ok(captured.enqueued.every((m) => m.application_id === 'app-1'))
    // Ids and URLs stay out of the message — the consumer re-reads the row, so a
    // retry always acts on current state.
    assert.deepEqual(Object.keys(captured.enqueued[0]).sort(), ['application_id', 'kind'])
  })

  it('writes the rows pending but enqueues nothing while the Drive secrets are unset', async () => {
    const res = await app.request(
      '/api/webhooks/google-form',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-webhook-secret': 'right-secret' },
        body: JSON.stringify({ ...VALID_PAYLOAD, 'file:Resume': 'id-resume' }),
      },
      { ...ENV, DOC_SYNC: queueStub(), ...{ GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', GOOGLE_REFRESH_TOKEN: '' } },
    )
    assert.equal(res.status, 200)
    assert.equal(captured.enqueued.length, 0)
    assert.equal(captured.documents[0].sync_status, 'pending')
  })

  it('still answers 200 when the enqueue fails, leaving the row pending', async () => {
    const res = await post(
      { ...VALID_PAYLOAD, 'file:Resume': 'id-resume' },
      'right-secret',
      undefined,
      queueStub(true),
    )
    assert.equal(res.status, 200)
    assert.equal(captured.documents[0].sync_status, 'pending')
    assert.equal(captured.enqueued.length, 0)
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
    assert.equal(byKind.get('resume').source_file_id, 'id-resume')
    assert.equal(byKind.get('name_blocked_resume').source_file_id, 'id-blind')
  })

  it('extracts the file id from a pasted Drive link', async () => {
    const res = await post(
      {
        ...VALID_PAYLOAD,
        Resume: 'https://drive.google.com/file/d/pasted-resume/view?usp=sharing',
        'Name-blocked resume': 'https://drive.google.com/open?id=pasted-blind',
      },
      'right-secret',
    )
    assert.equal(res.status, 200)

    const byKind = new Map(captured.documents.map((d) => [d.kind, d]))
    assert.equal(byKind.get('resume').source_file_id, 'pasted-resume')
    assert.equal(byKind.get('name_blocked_resume').source_file_id, 'pasted-blind')
    assert.equal(captured.enqueued.length, 2)
  })

  it('marks a non-Drive link failed with a readable reason instead of dropping it', async () => {
    const res = await post(
      { ...VALID_PAYLOAD, Resume: 'https://www.dropbox.com/s/abc/resume.pdf' },
      'right-secret',
    )
    assert.equal(res.status, 200)

    const doc = captured.documents[0]
    assert.equal(doc.sync_status, 'failed')
    assert.equal(doc.source_file_id, null)
    assert.match(doc.sync_error, /Google Drive/)
    // Nothing to fetch, so nothing is queued for it.
    assert.equal(captured.enqueued.length, 0)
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

  it('guards the Drive status probe behind admin auth', async () => {
    // The probe mints a Google token and names the connected account. It sits on
    // the otherwise secret-authenticated webhooks router, so the guard being
    // attached is the thing worth pinning.
    const res = await app.request('/api/webhooks/drive-status', { method: 'GET' }, ENV)
    assert.equal(res.status, 401)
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
