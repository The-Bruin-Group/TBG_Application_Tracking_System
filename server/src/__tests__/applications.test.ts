import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { SERVICE_KEY, answerUsers, call, pgrst, pgrstError, user } from './support/worker'

// The applicant form (submit, edit) and the admin's single advance, run in-
// process against a stubbed PostgREST. These pin who may write what; whether
// the rows satisfy the schema is the database suite's job.

const APPLICANT = user('applicant')
const OTHER_APPLICANT = user('applicant')
const MEMBER = user('member')
const ADMIN = user('admin')
const INACTIVE_ADMIN = user('admin', false)
const USERS = [APPLICANT, OTHER_APPLICANT, MEMBER, ADMIN, INACTIVE_ADMIN]

const CYCLE_ID = crypto.randomUUID()
const APP_ID = crypto.randomUUID()

const OPEN = new Date(Date.now() + 86_400_000).toISOString()
const CLOSED = new Date(Date.now() - 86_400_000).toISOString()

interface Write {
  table: string
  method: string
  url: string
  body: any
}

let writes: Write[]
let headers: Headers[]
let gets: string[]
/** The documents bucket: path to contents. */
let bucket: Map<string, string>
let copyFails: boolean
let state: {
  cycle: { year: number; field_config?: Record<string, unknown>; current_stage: string; applications_close_at: string; applications_open_at?: string; is_active?: boolean } | null
  app: Record<string, any> | null
  fail: { table: string; method: string; error: { code: string; message: string } } | null
  /** The questions on the cycle's form. */
  questions?: Record<string, unknown>[]
  /** The cohort the database would derive for an inserted row (#171). */
  cohort?: string
}

const realFetch = globalThis.fetch

function installStub() {
  writes = []
  headers = []
  gets = []
  copyFails = false
  bucket = new Map(
    ['resume.pdf', 'name_blocked_resume.pdf', 'headshot.jpg', 'headshot.png'].flatMap((f) => [
      [`${APPLICANT.id}/draft-${f}`, `draft ${f}`],
      [`${APPLICANT.id}/${f}`, `old ${f}`],
    ]),
  )
  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method || 'GET').toUpperCase()
    headers.push(new Headers(init?.headers))
    if (url.includes('/rest/v1/users')) return answerUsers(url, init, USERS)

    if (url.endsWith('/storage/v1/object/copy')) {
      const { sourceKey, destinationKey } = JSON.parse(init!.body as string)
      if (copyFails) return Response.json({ statusCode: '500', message: 'storage down' }, { status: 500 })
      const file = bucket.get(sourceKey)
      if (file === undefined) return Response.json({ statusCode: '404', error: 'not_found', message: 'Object not found' }, { status: 400 })
      bucket.set(destinationKey, file)
      return Response.json({ Key: `documents/${destinationKey}` })
    }
    if (url.endsWith('/storage/v1/object/documents') && method === 'DELETE') {
      for (const path of JSON.parse(init!.body as string).prefixes) bucket.delete(path)
      return Response.json([])
    }

    const table = new URL(url).pathname.replace('/rest/v1/', '')
    if (method !== 'GET') {
      writes.push({ table, method, url, body: init?.body ? JSON.parse(init.body as string) : undefined })
      if (state.fail && state.fail.table === table && state.fail.method === method) {
        return pgrstError(400, state.fail.error)
      }
      // Remember an inserted application, so the read-back finds it.
      if (table === 'applications' && method === 'POST') state.app = { cohort: state.cohort ?? 'freshman', ...writes.at(-1)!.body }
      // A status RPC changes the remembered row, so the read-back sees the decision.
      if (table === 'rpc/batch_set_candidate_status_for_actor' && state.app) {
        state.app = { ...state.app, status: writes.at(-1)!.body.p_status }
      }
      // The transition RPCs answer with the number of applications they changed.
      // PostgREST sends a scalar result as bare JSON, not wrapped in an array.
      if (table === 'rpc/batch_advance_candidates_for_actor' || table === 'rpc/batch_set_candidate_status_for_actor') {
        return Response.json(state.app ? 1 : 0)
      }
      return pgrst(init, null)
    }

    gets.push(url)
    if (table === 'cycles') return pgrst(init, state.cycle)
    if (table === 'questions') return Response.json(state.questions ?? [])
    if (table === 'applications') {
      if (!state.app) return pgrst(init, null)
      return pgrst(init, { ...state.app, cycle: state.cycle })
    }
    return pgrst(init, null)
  }) as typeof fetch
}

const SUBMISSION = {
  cycle_id: CYCLE_ID,
  applicant_id: APPLICANT.id,
  first_name: 'Jo',
  last_name: 'Bruin',
  email: 'jo@ucla.edu',
  phone: '3105550100',
  grad_year: 2029,
  standing: 'freshman',
  majors: 'Economics',
  gpa: 3.8,
  gpa_type: 'high_school',
  responses: [{ prompt_id: crypto.randomUUID(), answer: 'Because.' }],
  resume_filename: 'Jo Bruin.pdf',
  resume_url: `${APPLICANT.id}/draft-resume.pdf`,
  name_blocked_resume_filename: 'blind.pdf',
  name_blocked_resume_url: `${APPLICANT.id}/draft-name_blocked_resume.pdf`,
  headshot_filename: 'me.jpg',
  headshot_url: `${APPLICANT.id}/draft-headshot.jpg`,
}

const question = (id: string, more = {}) =>
  ({ id, prompt: 'Why?', type: 'text', options: [], is_required: true, word_limit: null, ...more })

const writesTo = (table: string, method?: string) =>
  writes.filter((w) => w.table === table && (!method || w.method === method))

describe('applications: submit', () => {
  beforeEach(() => {
    clearActorCache()
    state = {
      cycle: { year: 2026, current_stage: 'application', is_active: true, applications_open_at: CLOSED, applications_close_at: OPEN },
      app: null,
      fail: null,
    }
    installStub()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('refuses before applications open, and in a cycle that is not live', async () => {
    state.cycle!.applications_open_at = OPEN
    const early = await call('POST', '/api/applications', APPLICANT.id, SUBMISSION)
    assert.equal(early.status, 403)
    assert.deepEqual(await early.json(), { detail: 'applications are not open yet for this cycle.' })

    state.cycle!.applications_open_at = CLOSED
    state.cycle!.is_active = false
    assert.equal((await call('POST', '/api/applications', APPLICANT.id, SUBMISSION)).status, 403)
    assert.deepEqual(writes, [])
  })

  it('needs no UCLA UID, and ignores one sent in the body', async () => {
    const res = await call('POST', '/api/applications', APPLICANT.id, { ...SUBMISSION, ucla_uid: '999999999' })
    assert.equal(res.status, 201)
    assert.equal('ucla_uid' in writesTo('applications', 'POST')[0].body, false)
  })

  it('a form with GPA switched off records it as not reported, never 0', async () => {
    const { gpa: _gpa, ...noGpa } = SUBMISSION
    assert.equal((await call('POST', '/api/applications', APPLICANT.id, noGpa)).status, 422)
    state.cycle!.field_config = { gpa: { enabled: false } }
    assert.equal((await call('POST', '/api/applications', APPLICANT.id, noGpa)).status, 201)
    assert.equal(writesTo('applications', 'POST')[0].body.gpa, null)
  })

  it('an email already used in this cycle says so, rather than "you already have one"', async () => {
    const message = 'duplicate key value violates unique constraint "applications_cycle_email_idx"'
    state.fail = { table: 'applications', method: 'POST', error: { code: '23505', message } }
    const res = await call('POST', '/api/applications', APPLICANT.id, SUBMISSION)
    assert.equal(res.status, 409)
    assert.match(((await res.json()) as any).detail, /contact us/)
  })

  it('refuses a graduation year outside the cycle\'s range and writes nothing', async () => {
    for (const grad_year of [2025, 2033]) {
      const res = await call('POST', '/api/applications', APPLICANT.id, { ...SUBMISSION, grad_year })
      assert.equal(res.status, 422)
      assert.match(((await res.json()) as any).detail, /between 2026 and 2032/)
    }
    assert.deepEqual(writes, [])
    for (const grad_year of [2026, 2032]) {
      installStub()
      assert.equal((await call('POST', '/api/applications', APPLICANT.id, { ...SUBMISSION, grad_year })).status, 201)
    }
  })

  it('refuses a missing file, unless the designer switched it off', async () => {
    const { headshot_url: _url, ...noHeadshot } = SUBMISSION
    const res = await call('POST', '/api/applications', APPLICANT.id, noHeadshot)
    assert.equal(res.status, 422)
    assert.match(((await res.json()) as any).detail, /Missing: headshot\./)
    assert.deepEqual(writes, [])

    state.cycle!.field_config = { headshot: { enabled: false } }
    assert.equal((await call('POST', '/api/applications', APPLICANT.id, noHeadshot)).status, 201)
  })

  it('refuses a required question left out or blank', async () => {
    const id = crypto.randomUUID()
    state.questions = [question(id)]
    for (const responses of [[], [{ prompt_id: id, answer: '  ' }]]) {
      assert.equal((await call('POST', '/api/applications', APPLICANT.id, { ...SUBMISSION, responses })).status, 422)
    }
    assert.deepEqual(writes, [])
    const responses = [{ prompt_id: id, answer: 'Because.' }]
    assert.equal((await call('POST', '/api/applications', APPLICANT.id, { ...SUBMISSION, responses })).status, 201)
  })

  it('refuses an answer the form would not accept', async () => {
    const id = crypto.randomUUID()
    const cases: [Record<string, unknown>, string, number][] = [
      [{ word_limit: 2 }, 'one two three', 422],
      [{ word_limit: 3 }, 'one two three', 201],
      [{ type: 'dropdown', options: ['A'] }, 'B', 422],
      [{ type: 'checkbox', options: ['A', 'B, C'] }, 'A\nB, C', 201],
      [{ type: 'link' }, 'javascript:alert(1)', 422],
      [{ type: 'link' }, 'https://linkedin.com/in/jo', 201],
      [{ type: 'date' }, 'tomorrow', 422],
      [{ type: 'date' }, '0206-01-15', 422],
      [{ type: 'date', is_required: false }, '', 201],
    ]
    for (const [rules, answer, status] of cases) {
      installStub()
      state.questions = [question(id, rules)]
      const res = await call('POST', '/api/applications', APPLICANT.id, { ...SUBMISSION, responses: [{ prompt_id: id, answer }] })
      assert.equal(res.status, status, `${JSON.stringify(rules)} ${answer}`)
    }
  })

  it('401 without a token', async () => {
    assert.equal((await call('POST', '/api/applications', null, SUBMISSION)).status, 401)
  })

  it('refuses a submission for someone else and writes nothing', async () => {
    const res = await call('POST', '/api/applications', OTHER_APPLICANT.id, SUBMISSION)
    assert.equal(res.status, 403)
    assert.deepEqual(writes, [])
  })

  it('refuses after the deadline and writes nothing', async () => {
    state.cycle!.applications_close_at = CLOSED
    const res = await call('POST', '/api/applications', APPLICANT.id, SUBMISSION)
    assert.equal(res.status, 403)
    assert.deepEqual(await res.json(), { detail: 'applications are closed for this cycle.' })
    assert.deepEqual(writes, [])
  })

  it('404 for a cycle that does not exist', async () => {
    state.cycle = null
    assert.equal((await call('POST', '/api/applications', APPLICANT.id, SUBMISSION)).status, 404)
    assert.deepEqual(writes, [])
  })

  it('a form cached from before demographics were removed still submits, and the answers are dropped', async () => {
    const res = await call('POST', '/api/applications', APPLICANT.id, {
      ...SUBMISSION,
      demographics: { gender: 'woman', race_ethnicity: ['asian'] },
    })
    assert.equal(res.status, 201)
    assert.deepEqual(writesTo('demographics', 'POST'), [])
    assert.equal('demographics' in writesTo('applications', 'POST')[0].body, false)
  })

  it('#171: a senior is rejected at once, and the applicant is not shown it before Decision', async () => {
    state.cohort = 'senior'
    const res = await call('POST', '/api/applications', APPLICANT.id, { ...SUBMISSION, standing: 'senior', grad_year: 2027 })
    assert.equal(res.status, 201)
    const [rpc] = writesTo('rpc/batch_set_candidate_status_for_actor', 'POST')
    assert.equal(rpc.body.p_status, 'rejected')
    assert.equal(rpc.body.p_actor, null, 'the system rejected them, not the applicant')
    assert.equal(rpc.body.p_note, 'Auto-rejected: senior cohort')
    assert.equal(((await res.json()) as any).status, 'in_progress', 'held back until the Decision round')

    // The applicant's own read holds it back too, until the cycle reaches Decision.
    assert.equal(((await (await call('GET', '/api/applications/mine', APPLICANT.id)).json()) as any).status, 'in_progress')
    // Still, if they have been given a staff role since.
    for (const { id } of [MEMBER, ADMIN]) {
      state.app!.applicant_id = id
      assert.equal(((await (await call('GET', '/api/applications/mine', id)).json()) as any).status, 'in_progress')
    }
    state.app!.applicant_id = APPLICANT.id
    state.cycle!.current_stage = 'decision'
    assert.equal(((await (await call('GET', '/api/applications/mine', APPLICANT.id)).json()) as any).status, 'rejected')
  })

  it('#171: a freshman is not auto-rejected', async () => {
    const res = await call('POST', '/api/applications', APPLICANT.id, SUBMISSION)
    assert.equal(res.status, 201)
    assert.deepEqual(writesTo('rpc/batch_set_candidate_status_for_actor', 'POST'), [])
  })

  it('writes the application as the caller, never a stage the caller chose', async () => {
    const res = await call('POST', '/api/applications', APPLICANT.id, {
      ...SUBMISSION,
      stage: 'decision',
      status: 'accepted',
      pool: 'sophomore_plus',
    })
    assert.equal(res.status, 201)

    const [insert] = writesTo('applications', 'POST')
    assert.equal(insert.body.applicant_id, APPLICANT.id)
    assert.equal(insert.body.stage, 'application')
    assert.equal(insert.body.status, 'in_progress')
    assert.equal('pool' in insert.body, false)
    assert.match(insert.body.id, /^[0-9a-f-]{36}$/)

    const [event] = writesTo('application_events', 'POST')
    assert.equal(event.body.actor_id, APPLICANT.id)
    assert.equal(event.body.application_id, insert.body.id)

    const [responses] = writesTo('application_responses', 'POST')
    assert.equal('word_count' in responses.body[0], false, 'the trigger computes word_count')
  })

  it('a duplicate is 409', async () => {
    state.fail = { table: 'applications', method: 'POST', error: { code: '23505', message: 'duplicate key' } }
    const res = await call('POST', '/api/applications', APPLICANT.id, SUBMISSION)
    assert.equal(res.status, 409)
  })

  it('a failed follow-up write removes the application again', async () => {
    state.fail = { table: 'application_responses', method: 'POST', error: { code: '23503', message: 'fk' } }
    const res = await call('POST', '/api/applications', APPLICANT.id, SUBMISSION)
    assert.equal(res.status, 422)
    const [insert] = writesTo('applications', 'POST')
    const [cleanup] = writesTo('applications', 'DELETE')
    assert.ok(cleanup, 'the partial application is deleted')
    assert.equal(new URL(cleanup.url).searchParams.get('id'), `eq.${insert.body.id}`)
  })

  it('an unexpected database error is a generic 500', async () => {
    state.fail = { table: 'documents', method: 'POST', error: { code: '42P01', message: 'relation missing' } }
    const res = await call('POST', '/api/applications', APPLICANT.id, SUBMISSION)
    assert.equal(res.status, 500)
    assert.deepEqual(await res.json(), { detail: 'Internal Server Error' })
  })

  it('refuses a document path in another applicant\'s folder and writes nothing', async () => {
    const res = await call('POST', '/api/applications', APPLICANT.id, {
      ...SUBMISSION,
      resume_url: `${OTHER_APPLICANT.id}/draft-resume.pdf`,
    })
    assert.equal(res.status, 422)
    assert.deepEqual(writes, [])
  })

  it('files are copied into the application\'s folder and recorded there, with their real type', async () => {
    const res = await call('POST', '/api/applications', APPLICANT.id, {
      ...SUBMISSION,
      headshot_filename: 'me.png',
      headshot_url: `${APPLICANT.id}/draft-headshot.png`,
    })
    assert.equal(res.status, 201)
    const appId = writesTo('applications', 'POST')[0].body.id
    const [docs] = writesTo('documents', 'POST')
    assert.deepEqual(docs.body.map((d: any) => [d.storage_path, d.content_type]), [
      [`${appId}/resume.pdf`, 'application/pdf'],
      [`${appId}/name_blocked_resume.pdf`, 'application/pdf'],
      [`${appId}/headshot.png`, 'image/png'],
    ])
    assert.equal(bucket.get(`${appId}/resume.pdf`), 'draft resume.pdf')
    assert.equal(bucket.has(`${APPLICANT.id}/draft-resume.pdf`), false, 'the used draft is cleared')

    // A draft uploaded later is only a draft.
    bucket.set(`${APPLICANT.id}/draft-resume.pdf`, 'swapped')
    assert.equal(bucket.get(docs.body[0].storage_path), 'draft resume.pdf')
  })

  it('a headshot takes its thumbnail with it, and a missing one does not stop the submission', async () => {
    const draft = `${APPLICANT.id}/draft-headshot-thumb.jpg`
    bucket.set(draft, 'thumb')
    assert.equal((await call('POST', '/api/applications', APPLICANT.id, SUBMISSION)).status, 201)
    const appId = writesTo('applications', 'POST')[0].body.id
    assert.equal(bucket.get(`${appId}/headshot-thumb.jpg`), 'thumb')
    assert.equal(bucket.has(draft), false, 'the used draft is cleared')
  })

  it('a file uploaded before drafts existed still submits, and the original is kept', async () => {
    const old = `${APPLICANT.id}/resume.pdf`
    assert.equal((await call('POST', '/api/applications', APPLICANT.id, { ...SUBMISSION, resume_url: old })).status, 201)
    const [docs] = writesTo('documents', 'POST')
    assert.equal(bucket.get(docs.body[0].storage_path), 'old resume.pdf')
    assert.ok(bucket.has(old), 'an earlier application may still use it')
  })

  it('a file that never arrived is refused by name, and nothing is left behind', async () => {
    bucket.delete(`${APPLICANT.id}/draft-resume.pdf`)
    const before = [...bucket.keys()]
    const res = await call('POST', '/api/applications', APPLICANT.id, SUBMISSION)
    assert.equal(res.status, 422)
    assert.deepEqual(await res.json(), { detail: 'Your resume did not finish uploading. Please upload it again.' })
    assert.equal(writesTo('applications', 'DELETE').length, 1)
    assert.deepEqual([...bucket.keys()], before)
  })

  it('a failed submission keeps the drafts, so it can be sent again', async () => {
    const before = [...bucket.keys()]
    copyFails = true
    assert.equal((await call('POST', '/api/applications', APPLICANT.id, SUBMISSION)).status, 500)
    copyFails = false
    state.fail = { table: 'documents', method: 'POST', error: { code: '42P01', message: 'relation missing' } }
    assert.equal((await call('POST', '/api/applications', APPLICANT.id, SUBMISSION)).status, 500)
    assert.deepEqual([...bucket.keys()], before)
    state.fail = null
    assert.equal((await call('POST', '/api/applications', APPLICANT.id, SUBMISSION)).status, 201)
  })

  it('every database call uses the service key', async () => {
    await call('POST', '/api/applications', APPLICANT.id, SUBMISSION)
    for (const h of headers) assert.equal(h.get('apikey'), SERVICE_KEY)
  })
})

describe('applications: edit', () => {
  const EDIT = { first_name: 'Joanna', responses: [{ prompt_id: crypto.randomUUID(), answer: 'Still because.' }] }

  beforeEach(() => {
    clearActorCache()
    state = {
      cycle: { year: 2026, current_stage: 'application', applications_close_at: OPEN },
      app: { id: APP_ID, applicant_id: APPLICANT.id, cycle_id: CYCLE_ID, grad_year: 2029, standing: 'freshman', stage: 'application', status: 'in_progress' },
      fail: null,
    }
    installStub()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  describe('from a page that is out of date', () => {
    const loaded = async () => ((await (await call('GET', '/api/applications/mine', APPLICANT.id)).json()) as any).version as string
    const save = (seen_version: string | undefined, more = {}) =>
      call('PATCH', `/api/applications/${APP_ID}`, APPLICANT.id, { ...EDIT, phone: '3105550100', ...more, seen_version })
    beforeEach(() => Object.assign(state.app!, { first_name: 'Jo', last_name: 'Bruin', phone: '3105550100' }))

    it('is refused, says nothing about a decision, and writes nothing', async () => {
      const seen = await loaded()
      state.app!.phone = '3105550177'
      const res = await save(seen)
      const body = (await res.json()) as any
      assert.deepEqual([res.status, body.code], [409, 'stale'])
      assert.doesNotMatch(body.detail, /decision|reject|accept|review|round|status|stage|admin/i)
      assert.deepEqual(writes, [])
      assert.equal((await save(await loaded())).status, 200)
    })

    // Hard rule: a refusal here would tell them that something was decided.
    it('a decision, a round change or anything else staff do is never a reason to refuse', async () => {
      const seen = await loaded()
      for (const change of [
        { status: 'rejected' }, { status: 'accepted' }, { stage: 'coffee_chat', status: 'in_progress' }, { cohort: 'senior' },
        { decision_notified_at: OPEN }, { updated_at: OPEN },
      ]) {
        Object.assign(state.app!, change)
        assert.equal(await loaded(), seen, JSON.stringify(change))
        assert.equal((await save(seen)).status, 200, JSON.stringify(change))
      }
    })

    it('saving what is already there is not a clash, so a lost answer can be retried', async () => {
      const seen = await loaded()
      state.app!.first_name = 'Joanna'
      state.app!.middle_name = null
      assert.equal((await save(seen, { responses: [] })).status, 200)
    })

    it('a tab from before this check still saves', async () => {
      state.app!.phone = '3105550177'
      assert.equal((await save(undefined)).status, 200)
    })
  })

  it('another applicant gets 404 and nothing is written', async () => {
    const res = await call('PATCH', `/api/applications/${APP_ID}`, OTHER_APPLICANT.id, EDIT)
    assert.equal(res.status, 404)
    assert.deepEqual(writes, [])
  })

  it('a member can see it but not change it: 403', async () => {
    const res = await call('PATCH', `/api/applications/${APP_ID}`, MEMBER.id, EDIT)
    assert.equal(res.status, 403)
    assert.deepEqual(writes, [])
  })

  it('a deactivated admin is nobody: 404', async () => {
    const res = await call('PATCH', `/api/applications/${APP_ID}`, INACTIVE_ADMIN.id, EDIT)
    assert.equal(res.status, 404)
    assert.deepEqual(writes, [])
  })

  it('the applicant edits until the deadline', async () => {
    const res = await call('PATCH', `/api/applications/${APP_ID}`, APPLICANT.id, EDIT)
    assert.equal(res.status, 200)
    const [update] = writesTo('applications', 'PATCH')
    assert.equal(update.body.first_name, 'Joanna')
  })

  it('after the deadline the applicant gets 403 and nothing is written', async () => {
    state.cycle!.applications_close_at = CLOSED
    const res = await call('PATCH', `/api/applications/${APP_ID}`, APPLICANT.id, EDIT)
    assert.equal(res.status, 403)
    assert.deepEqual(await res.json(), { detail: 'applications are closed for this cycle.' })
    assert.deepEqual(writes, [])
  })

  it('a withdrawn application cannot be edited by the applicant: 409; an admin still can', async () => {
    state.app!.status = 'withdrawn'
    assert.equal((await call('PATCH', `/api/applications/${APP_ID}`, APPLICANT.id, EDIT)).status, 409)
    assert.deepEqual(writes, [])
    assert.equal((await call('PATCH', `/api/applications/${APP_ID}`, ADMIN.id, EDIT)).status, 200)
  })

  it('an email another applicant uses is a 409 that says so', async () => {
    const message = 'duplicate key value violates unique constraint "applications_cycle_email_idx"'
    state.fail = { table: 'applications', method: 'PATCH', error: { code: '23505', message } }
    for (const path of ['', '/contact']) {
      const res = await call('PATCH', `/api/applications/${APP_ID}${path}`, APPLICANT.id, { email: 'taken@ucla.edu' })
      assert.equal(res.status, 409)
      assert.match(((await res.json()) as any).detail, /this email already exists/)
    }
  })

  it('holds a changed graduation year to the range, and leaves an old one alone', async () => {
    assert.equal((await call('PATCH', `/api/applications/${APP_ID}`, APPLICANT.id, { grad_year: 2001 })).status, 422)
    assert.deepEqual(writes, [])
    state.app!.grad_year = 2001
    assert.equal((await call('PATCH', `/api/applications/${APP_ID}`, APPLICANT.id, { grad_year: 2001 })).status, 200)
  })

  it('refuses to blank a required answer, but not to leave it out', async () => {
    const id = crypto.randomUUID()
    state.questions = [question(id)]
    const blank = { responses: [{ prompt_id: id, answer: '' }] }
    assert.equal((await call('PATCH', `/api/applications/${APP_ID}`, APPLICANT.id, blank)).status, 422)
    assert.deepEqual(writes, [])
    assert.equal((await call('PATCH', `/api/applications/${APP_ID}`, APPLICANT.id, EDIT)).status, 200)
  })

  it('an admin edits after the deadline', async () => {
    state.cycle!.applications_close_at = CLOSED
    const res = await call('PATCH', `/api/applications/${APP_ID}`, ADMIN.id, EDIT)
    assert.equal(res.status, 200)
  })

  it('writes only form columns, whatever the body carries', async () => {
    await call('PATCH', `/api/applications/${APP_ID}`, APPLICANT.id, {
      ...EDIT,
      stage: 'decision',
      status: 'accepted',
      pool: 'sophomore_plus',
      applicant_id: OTHER_APPLICANT.id,
      cycle_id: crypto.randomUUID(),
    })
    const [update] = writesTo('applications', 'PATCH')
    for (const key of ['stage', 'status', 'pool', 'applicant_id', 'cycle_id', 'standing']) {
      assert.equal(key in update.body, false, key)
    }
  })

  it('standing is locked after submission: 422', async () => {
    const res = await call('PATCH', `/api/applications/${APP_ID}`, APPLICANT.id, { standing: 'junior' })
    assert.equal(res.status, 422)
    assert.deepEqual(writes, [])
  })

  it('refuses a document path in another folder and writes nothing', async () => {
    const res = await call('PATCH', `/api/applications/${APP_ID}`, APPLICANT.id, {
      resume_filename: 'r.pdf',
      resume_url: `${crypto.randomUUID()}/resume.pdf`,
    })
    assert.equal(res.status, 422)
    assert.deepEqual(writes, [])
  })

  it('keeps a document already in the application\'s folder', async () => {
    const res = await call('PATCH', `/api/applications/${APP_ID}`, APPLICANT.id, {
      name_blocked_resume_filename: 'blind.pdf',
      name_blocked_resume_url: `${APP_ID}/name_blocked_resume.pdf`,
    })
    assert.equal(res.status, 200)
    const [docs] = writesTo('documents', 'POST')
    assert.equal(docs.body[0].storage_path, `${APP_ID}/name_blocked_resume.pdf`)
  })

  it('a replaced file is marked ready, and a file merely sent back is not', async () => {
    const res = await call('PATCH', `/api/applications/${APP_ID}`, APPLICANT.id, {
      resume_filename: 'new.pdf',
      resume_url: `${APP_ID}/resume.pdf`,
      resume_byte_size: 1234,
      name_blocked_resume_filename: 'name_blocked_resume.pdf',
      name_blocked_resume_url: `${APP_ID}/name_blocked_resume.pdf`,
    })
    assert.equal(res.status, 200)
    const [update, ...others] = writesTo('documents', 'PATCH')
    assert.equal(others.length, 0)
    assert.deepEqual(update.body, { sync_status: 'ready', sync_error: null, source_file_id: null })
    assert.equal(new URL(update.url).searchParams.get('application_id'), `eq.${APP_ID}`)
    assert.equal(new URL(update.url).searchParams.get('kind'), 'in.(resume)')
  })

  it('an edit with no new file leaves every document status alone', async () => {
    const res = await call('PATCH', `/api/applications/${APP_ID}`, APPLICANT.id, {
      resume_filename: 'resume.pdf',
      resume_url: `${APP_ID}/resume.pdf`,
    })
    assert.equal(res.status, 200)
    assert.deepEqual(writesTo('documents', 'PATCH'), [])
  })
})

describe('applications: the applicant\'s own', () => {
  beforeEach(() => {
    clearActorCache()
    state = {
      cycle: { year: 2026, current_stage: 'application', applications_close_at: CLOSED },
      app: { id: APP_ID, applicant_id: APPLICANT.id, stage: 'coffee_chat', status: 'in_progress', gpa: '3.80' },
      fail: null,
    }
    installStub()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('"mine" is looked up by the caller, whatever else the request says', async () => {
    const res = await call('GET', `/api/applications/mine?cycle_id=${CYCLE_ID}&applicant_id=${OTHER_APPLICANT.id}`, APPLICANT.id)
    assert.equal(res.status, 200)
    assert.equal(((await res.json()) as { id: string }).id, APP_ID)
    const lookup = new URL(gets[0])
    assert.equal(lookup.searchParams.get('applicant_id'), `eq.${APPLICANT.id}`)
    assert.equal(lookup.searchParams.get('cycle_id'), `eq.${CYCLE_ID}`)
  })

  it('"mine" is null when there is none', async () => {
    state.app = null
    const res = await call('GET', '/api/applications/mine', APPLICANT.id)
    assert.equal(res.status, 200)
    assert.equal(await res.json(), null)
  })

  it('withdraw sets the status and records the applicant in one RPC', async () => {
    const res = await call('POST', '/api/applications/withdraw', APPLICANT.id, { cycle_id: CYCLE_ID, reason: '  ' })
    assert.equal(res.status, 200)
    // No target stage: the RPC leaves the round as it is (the database suite
    // pins that). A blank reason falls back to the default note.
    assert.deepEqual(writes.map((w) => [w.table, w.method, w.body]), [
      [
        'rpc/batch_set_candidate_status_for_actor',
        'POST',
        { p_app_ids: [APP_ID], p_status: 'withdrawn', p_note: 'Application withdrawn by candidate', p_actor: APPLICANT.id },
      ],
    ])
    const lookup = new URL(gets[0])
    assert.equal(lookup.searchParams.get('applicant_id'), `eq.${APPLICANT.id}`)
  })

  it('the applicant\'s reason is the event note', async () => {
    await call('POST', '/api/applications/withdraw', APPLICANT.id, { cycle_id: CYCLE_ID, reason: '  Took another offer ' })
    assert.equal(writes[0].body.p_note, 'Took another offer')
  })

  it('a failed withdraw is a 500 and nothing else is written', async () => {
    state.fail = { table: 'rpc/batch_set_candidate_status_for_actor', method: 'POST', error: { code: '42501', message: 'nope' } }
    const res = await call('POST', '/api/applications/withdraw', APPLICANT.id, { cycle_id: CYCLE_ID })
    assert.equal(res.status, 500)
    assert.deepEqual(writes.map((w) => w.table), ['rpc/batch_set_candidate_status_for_actor'])
  })

  it('withdrawing twice changes nothing the second time', async () => {
    state.app!.status = 'withdrawn'
    const res = await call('POST', '/api/applications/withdraw', APPLICANT.id, { cycle_id: CYCLE_ID })
    assert.deepEqual(await res.json(), { application_id: APP_ID, already_withdrawn: true })
    assert.deepEqual(writes, [])
  })

  it('contact info: the applicant after the deadline, or an admin; a member 403, anyone else 404', async () => {
    const body = { email: ' New@UCLA.edu ', phone: ' +44 20 7946 0958 ' }
    assert.equal((await call('PATCH', `/api/applications/${APP_ID}/contact`, APPLICANT.id, body)).status, 204)
    assert.equal((await call('PATCH', `/api/applications/${APP_ID}/contact`, ADMIN.id, body)).status, 204)
    assert.equal((await call('PATCH', `/api/applications/${APP_ID}/contact`, MEMBER.id, body)).status, 403)
    assert.equal((await call('PATCH', `/api/applications/${APP_ID}/contact`, OTHER_APPLICANT.id, body)).status, 404)
    const updates = writesTo('applications', 'PATCH')
    assert.equal(updates.length, 2)
    assert.deepEqual(Object.keys(updates[0].body).sort(), ['email', 'phone', 'updated_at'])
    assert.equal(updates[0].body.email, 'new@ucla.edu')
    assert.equal(updates[0].body.phone, '+44 20 7946 0958')
  })

  it('an applicant cannot erase their phone number or leave one that reaches nobody', async () => {
    state.cycle = { ...state.cycle!, is_active: true, applications_close_at: '2099-01-01T00:00:00Z' }
    state.app!.phone = '3105550100'
    const attempts = [
      (phone: string) => call('PATCH', `/api/applications/${APP_ID}/contact`, APPLICANT.id, { email: 'a@b.co', phone }),
      (phone: string) => call('PATCH', `/api/applications/${APP_ID}`, APPLICANT.id, { phone }),
    ]
    for (const send of attempts) for (const phone of ['', 'abc']) assert.equal((await send(phone)).status, 422, phone)
    assert.equal((await call('POST', '/api/applications', APPLICANT.id, { ...SUBMISSION, phone: 'abc' })).status, 422)
    assert.deepEqual(writes, [])

    // One saved before this rule doesn't block a new email, and an admin may do either.
    state.app!.phone = '555'
    assert.equal((await attempts[0]('555')).status, 204)
    assert.equal((await call('PATCH', `/api/applications/${APP_ID}/contact`, ADMIN.id, { email: 'a@b.co', phone: '' })).status, 204)
    // Nor does a cycle that doesn't ask for one.
    state.cycle!.field_config = { phone: { enabled: false } }
    assert.equal((await attempts[0]('')).status, 204)
  })

  it('a withdrawn application\'s contact info is left alone: 409', async () => {
    state.app!.status = 'withdrawn'
    const res = await call('PATCH', `/api/applications/${APP_ID}/contact`, APPLICANT.id, { email: 'a@b.co' })
    assert.equal(res.status, 409)
    assert.deepEqual(writes, [])
  })
})
