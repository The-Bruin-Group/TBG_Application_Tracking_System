import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { SERVICE_KEY, answerUsers, call, user } from './support/worker'

// Stage 2e: the remaining screens' reads and admin functions, each behind the
// same line its policy or function guard drew.

const ADMIN = user('admin')
const MEMBER = user('member')
const APPLICANT = user('applicant')
const USERS = [ADMIN, MEMBER, APPLICANT]
const CYCLE_ID = crypto.randomUUID()

let rpcs: { name: string; body: any }[]
let reads: URL[]
let writes: { url: URL; method: string; body: any }[]
let headers: Headers[]
let roster: Record<string, unknown>[]
let assignments: { application_id: string; reviewer_id: string; stage: string }[]
let cycleStage: string | null
let events: Record<string, unknown>[]
const APP_ID = crypto.randomUUID()

const realFetch = globalThis.fetch

function installStub() {
  rpcs = []
  reads = []
  writes = []
  headers = []
  roster = []
  assignments = []
  cycleStage = null
  events = []
  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    headers.push(new Headers(init?.headers))
    const isRead = (init?.method || 'GET').toUpperCase() === 'GET'
    // The actor lookup is a read; a name update is a write to the same table.
    if (url.includes('/rest/v1/users') && isRead && new URL(url).searchParams.get('select') === 'id,role,is_active') {
      return answerUsers(url, init, USERS)
    }
    const rpc = url.match(/\/rest\/v1\/rpc\/([a-z_]+)/)
    if (rpc) {
      rpcs.push({ name: rpc[1], body: JSON.parse(init!.body as string) })
      return Response.json([])
    }
    const u = new URL(url)
    const method = (init?.method || 'GET').toUpperCase()
    if (method !== 'GET') {
      writes.push({ url: u, method, body: JSON.parse(init!.body as string) })
      return Response.json([{ id: 'u1' }])
    }
    reads.push(u)
    if (u.pathname.endsWith('/applications') && u.searchParams.get('id') === `eq.${APP_ID}`) {
      return Response.json([{ id: APP_ID, applicant_id: APPLICANT.id }])
    }
    if (u.pathname.endsWith('/applications')) return Response.json(roster)
    if (u.pathname.endsWith('/cycles') && cycleStage) return Response.json([{ current_stage: cycleStage }])
    if (u.pathname.endsWith('/review_assignments')) return Response.json(assignments)
    if (u.pathname.endsWith('/application_events') && u.searchParams.get('to_status') === 'eq.withdrawn') return Response.json(events)
    return Response.json([])
  }) as typeof fetch
}

type Route = [method: string, path: string, body?: unknown]

const STAFF: Route[] = [
  ['GET', `/api/referrals?cycle_id=${CYCLE_ID}`],
  ['GET', `/api/attendance?cycle_id=${CYCLE_ID}&stage=coffee_chat`],
  ['GET', `/api/applications?cycle_id=${CYCLE_ID}`],
  ['GET', `/api/applications/${APP_ID}/reviews`],
  ['GET', `/api/groups?cycle_id=${CYCLE_ID}&stage=coffee_chat`],
  ['GET', `/api/team/members?cycle_id=${CYCLE_ID}&stage=application`],
  ['GET', '/api/team/staff'],
]

const LOCKED = ['first_name', 'last_name', 'email', 'standing', 'grad_year', 'major', 'second_major']
const WHY = { key: 'why', prompt: 'Why?', help_text: null, type: 'text', options: [], is_required: true, blind_visible: true, word_limit: 250 }
const FORM = {
  steps: [{ id: 'a', title: 'About you', description: '', fields: [...LOCKED, 'phone', 'q:why'] }],
  help: { phone: 'Cell' },
  questions: [WHY],
}

const ADMIN_ONLY: Route[] = [
  ['GET', `/api/groups/groupable?cycle_id=${CYCLE_ID}&stage=coffee_chat`],
  ['GET', `/api/cycles/${CYCLE_ID}/form`],
  ['PUT', `/api/cycles/${CYCLE_ID}/form`, FORM],
  ['GET', '/api/team/users/search?q=ab'],
  ['PATCH', `/api/team/users/${crypto.randomUUID()}/name`, { first_name: 'Jo', last_name: 'Bruin' }],
]

describe('stage 2e reads and admin functions', () => {
  beforeEach(() => {
    clearActorCache()
    installStub()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('staff reads: 401 anonymous, 403 applicant, 200 member — and nothing read for the refused', async () => {
    for (const [method, path] of STAFF) {
      assert.equal((await call(method, path, null)).status, 401, path)
      assert.equal((await call(method, path, APPLICANT.id)).status, 403, path)
    }
    assert.deepEqual(reads, [])
    for (const [method, path] of STAFF) assert.equal((await call(method, path, MEMBER.id)).status, 200, path)
  })

  it('admin functions: 403 for members and applicants with no call made; 2xx for an admin', async () => {
    for (const who of [MEMBER, APPLICANT]) {
      for (const [method, path, body] of ADMIN_ONLY) {
        assert.equal((await call(method, path, who.id, body)).status, 403, `${who.role} ${method} ${path}`)
      }
    }
    assert.deepEqual(rpcs, [])
    assert.deepEqual(reads, [])
    for (const [method, path, body] of ADMIN_ONLY) {
      const status = (await call(method, path, ADMIN.id, body)).status
      assert.ok(status >= 200 && status < 300, `${method} ${path} → ${status}`)
    }
  })

  it('saving the form sends its layout, questions and which standard fields it asks for', async () => {
    assert.equal((await call('PUT', `/api/cycles/${CYCLE_ID}/form`, ADMIN.id, FORM)).status, 200)
    const [save, read] = rpcs as { name: string; body: any }[]
    assert.equal(save.name, 'save_application_form')
    assert.deepEqual(save.body.p_layout, { steps: FORM.steps, help: FORM.help })
    assert.deepEqual(save.body.p_questions, [WHY])
    assert.deepEqual(save.body.p_field_config.phone, { enabled: true })
    assert.deepEqual(save.body.p_field_config.gpa, { enabled: false })
    assert.equal(read.name, 'read_application_form')
  })

  it('a form changed since the page loaded is a 409 marked as out of date', async () => {
    const serve = globalThis.fetch
    globalThis.fetch = (async (input: any, init?: RequestInit) =>
      String(input.url ?? input).endsWith('/rpc/save_application_form')
        ? Response.json(JSON.parse(init!.body as string).p_seen === 'old' ? { code: 'PT412', message: 'Changed by someone else.' } : null, {
            status: JSON.parse(init!.body as string).p_seen === 'old' ? 412 : 200,
          })
        : serve(input, init)) as typeof fetch
    const save = (seen_version?: string) => call('PUT', `/api/cycles/${CYCLE_ID}/form`, ADMIN.id, { ...FORM, seen_version })
    const refused = await save('old')
    assert.equal(refused.status, 409)
    assert.deepEqual(await refused.json(), { detail: 'Changed by someone else.', code: 'stale' })
    assert.equal((await save('current')).status, 200)
    assert.equal((await save()).status, 200)
  })

  it('refuses a form that does not hang together, and saves nothing', async () => {
    const [step] = FORM.steps
    const fields = (f: string[]) => ({ ...FORM, steps: [{ ...step, fields: f }] })
    const dropdown = (options: string[]) => ({ ...FORM, questions: [{ ...WHY, type: 'dropdown', options }] })
    const bad = {
      'a locked field missing': fields(['q:why']),
      'a question not placed': fields(LOCKED),
      'a field twice': fields([...step.fields, 'phone']),
      'an unknown field': fields([...step.fields, 'ssn']),
      'no options': dropdown([]),
      'the same option twice': dropdown(['A', 'A ']),
      'a blank option': dropdown(['A', ' ']),
      'no steps': { ...FORM, steps: [] },
    }
    for (const [why, form] of Object.entries(bad)) {
      assert.equal((await call('PUT', `/api/cycles/${CYCLE_ID}/form`, ADMIN.id, form)).status, 422, why)
    }
    assert.deepEqual(rpcs, [])
  })

  it('the retired Google Form sync answers 410, so an old Apps Script fails loudly instead of losing submissions', async () => {
    for (const path of ['/api/webhooks/google-form', '/api/webhooks/google-form?secret=x', '/api/webhooks/secret']) {
      const res = await call('POST', path, null, { Email: 'a@ucla.edu' })
      assert.equal(res.status, 410, path)
      assert.match(((await res.json()) as any).error, /retired/)
    }
  })

  it('reads are scoped by the query, and every call uses the service key', async () => {
    await call('GET', `/api/attendance?cycle_id=${CYCLE_ID}&stage=coffee_chat`, MEMBER.id)
    const [r] = reads
    assert.ok(r.pathname.endsWith('/round_attendance'))
    assert.equal(r.searchParams.get('cycle_id'), `eq.${CYCLE_ID}`)
    assert.equal(r.searchParams.get('stage'), 'eq.coffee_chat')
    for (const h of headers) assert.equal(h.get('apikey'), SERVICE_KEY)
  })

  it('reviews of an application: every one for an admin, only their own for a member', async () => {
    await call('GET', `/api/applications/${APP_ID}/reviews`, ADMIN.id)
    await call('GET', `/api/applications/${APP_ID}/reviews`, MEMBER.id)
    const [adminRead, memberRead] = reads.filter((u) => u.pathname.endsWith('/reviews'))
    assert.equal(adminRead.searchParams.has('reviewer_id'), false)
    assert.equal(memberRead.searchParams.get('reviewer_id'), `eq.${MEMBER.id}`)
    assert.equal(memberRead.searchParams.get('application_id'), `eq.${APP_ID}`)
  })

  it('written answers: admins and the applicant who wrote them; anyone else, members included, 404', async () => {
    assert.equal((await call('GET', `/api/applications/${APP_ID}/responses`, ADMIN.id)).status, 200)
    assert.equal((await call('GET', `/api/applications/${APP_ID}/responses`, MEMBER.id)).status, 404)
    assert.equal((await call('GET', `/api/applications/${APP_ID}/responses`, APPLICANT.id)).status, 200)
    const stranger = user('applicant')
    USERS.push(stranger)
    assert.equal((await call('GET', `/api/applications/${APP_ID}/responses`, stranger.id)).status, 404)
  })

  it('why someone withdrew: admins only, in their own words, the latest one', async () => {
    const app = (id: string, status: string) => ({ id, applicant_id: `person-${id}`, full_name: id, status })
    roster = [app('told', 'withdrawn'), app('silent', 'withdrawn'), app('by-staff', 'withdrawn'), app('active', 'in_progress')]
    const event = (application_id: string, note: string, actor_id = `person-${application_id}`) => ({ application_id, actor_id, note })
    events = [
      event('told', 'Old reason'),
      event('told', 'Took another offer'),
      event('silent', 'Application withdrawn by candidate'),
      event('by-staff', 'Asked us by email', ADMIN.id),
    ]
    const reasons = async (who: string) => {
      const rows = (await (await call('GET', `/api/applications?cycle_id=${CYCLE_ID}`, who)).json()) as { id: string; withdrawal_reason?: string }[]
      return Object.fromEntries(rows.filter((r) => 'withdrawal_reason' in r).map((r) => [r.id, r.withdrawal_reason]))
    }
    assert.deepEqual(await reasons(ADMIN.id), { told: 'Took another offer' })
    const asked = reads.find((u) => u.pathname.endsWith('/application_events') && u.searchParams.get('to_status'))!
    assert.equal(asked.searchParams.get('application_id'), 'in.(told,silent,by-staff)')

    reads = []
    assert.deepEqual(await reasons(MEMBER.id), {})
    assert.ok(!reads.some((u) => u.pathname.endsWith('/application_events')))
  })

  it('members are not shown decisions, withdrawals or phone numbers', async () => {
    cycleStage = 'coffee_chat'
    const app = (id: string, status: string, stage: string) => ({ id, applicant_id: `person-${id}`, full_name: id, status, stage, phone: '3105550100' })
    roster = [
      app('waiting', 'in_progress', 'coffee_chat'),
      app('advanced', 'in_progress', 'group_showcase'),
      app('accepted', 'accepted', 'decision'),
      app('auto-rejected', 'rejected', 'decision'),
      app('cut-earlier', 'rejected', 'application'),
      app('withdrawn', 'withdrawn', 'coffee_chat'),
    ]
    const read = async (who: string) =>
      (await (await call('GET', `/api/applications?cycle_id=${CYCLE_ID}`, who)).json()) as Record<string, unknown>[]

    const member = await read(MEMBER.id)
    assert.deepEqual(
      member.map((r) => [r.id, r.status, r.stage]),
      [
        ['waiting', 'in_progress', 'coffee_chat'],
        ['advanced', 'in_progress', 'coffee_chat'],
        ['accepted', 'in_progress', 'coffee_chat'],
        ['auto-rejected', 'in_progress', 'coffee_chat'],
        ['cut-earlier', 'in_progress', 'application'],
      ],
    )
    for (const row of member) {
      for (const field of ['phone', 'auto_rejected', 'needs_reviewer', 'withdrawal_reason']) assert.equal(field in row, false, field)
    }
    const admin = await read(ADMIN.id)
    assert.deepEqual(admin.map((r) => [r.status, r.stage, r.phone]), roster.map((r) => [r.status, r.stage, r.phone]))
  })

  it('an admin sees who in this round still needs a reviewer', async () => {
    const app = (id: string, status = 'in_progress', stage = 'coffee_chat') => ({ id, applicant_id: null, full_name: id, status, stage })
    roster = [app('none'), app('has-one'), app('last-round-only'), app('rejected', 'rejected'), app('moved-on', 'in_progress', 'group_showcase')]
    assignments = [
      { application_id: 'has-one', reviewer_id: MEMBER.id, stage: 'coffee_chat' },
      { application_id: 'last-round-only', reviewer_id: MEMBER.id, stage: 'application' },
    ]
    const needing = async () => {
      const rows = (await (await call('GET', `/api/applications?cycle_id=${CYCLE_ID}`, ADMIN.id)).json()) as { id: string; needs_reviewer: boolean }[]
      return rows.filter((r) => r.needs_reviewer).map((r) => r.id)
    }
    cycleStage = 'coffee_chat'
    assert.deepEqual(await needing(), ['none', 'last-round-only'])
    cycleStage = 'decision'
    assert.deepEqual(await needing(), [])
  })

  it('your own name: staff only, trimmed, only the name columns, a first name required', async () => {
    assert.equal((await call('PATCH', '/api/me/name', APPLICANT.id, { first_name: 'A' })).status, 403)
    assert.equal((await call('PATCH', '/api/me/name', MEMBER.id, { first_name: '   ', last_name: 'X' })).status, 422)
    assert.equal((await call('PATCH', '/api/me/name', MEMBER.id, { first_name: 'x'.repeat(101) })).status, 422)
    assert.equal(writes.length, 0)
    const res = await call('PATCH', '/api/me/name', MEMBER.id, { first_name: '  Jo ', last_name: ' Bruin ', role: 'admin' })
    assert.equal(res.status, 204)
    assert.equal(writes.length, 1)
    assert.deepEqual(writes[0].body, { first_name: 'Jo', last_name: 'Bruin' })
    assert.equal(writes[0].url.searchParams.get('id'), `eq.${MEMBER.id}`)
  })

  it('the team roster counts comparisons in the resume round, and nothing after it', async () => {
    await call('GET', `/api/team/members?cycle_id=${CYCLE_ID}&stage=application`, MEMBER.id)
    await call('GET', `/api/team/members?cycle_id=${CYCLE_ID}&stage=coffee_chat`, MEMBER.id)
    assert.deepEqual(rpcs.map((r) => r.name), ['pairwise_reviewer_progress'])
  })
})
