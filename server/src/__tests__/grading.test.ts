import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { SERVICE_KEY, answerUsers, call, pgrst, user } from './support/worker'

// Stage 2c: the grading queue. The agreed rules land on the grading surface
// here: names by the application's own cycle, one resume chosen by the Worker,
// headshots for staff in every round.

const MEMBER = user('member')
const OTHER_MEMBER = user('member')
const ADMIN = user('admin')
const APPLICANT = user('applicant')
const USERS = [MEMBER, OTHER_MEMBER, ADMIN, APPLICANT]

const CYCLE_ID = crypto.randomUUID()
const GROUP_ID = crypto.randomUUID()
const A1 = crypto.randomUUID()
const A2 = crypto.randomUUID()
const GONE = crypto.randomUUID()

let cycle: { current_stage: string; applications_close_at: string | null }
let apps: Record<string, any>
let docs: { application_id: string; kind: string; storage_path: string; sync_status: string }[]
let assignments: { application_id: string; reviewer_id: string; stage: string }[]
let groupMembers: { application_id: string; group_id: string; stage: string }[]
let gets: URL[]
let signed: string[]
let headers: Headers[]

const realFetch = globalThis.fetch

const inList = (u: URL, col: string) =>
  (u.searchParams.get(col) ?? '').replace(/^in\.\(|\)$/g, '').split(',').map((v) => v.replace(/^"|"$/g, ''))
const eq = (u: URL, col: string) => u.searchParams.get(col)?.replace(/^eq\./, '')

function installStub() {
  gets = []
  signed = []
  headers = []
  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    headers.push(new Headers(init?.headers))
    if (url.endsWith('/storage/v1/object/sign/documents')) {
      const { paths } = JSON.parse(init!.body as string) as { paths: string[] }
      signed.push(...paths)
      return Response.json(paths.map((path) => ({ path, signedURL: `/object/sign/documents/${path}?t=1`, error: null })))
    }
    if (url.includes('/rest/v1/users')) return answerUsers(url, init, USERS)
    const u = new URL(url)
    gets.push(u)
    const table = u.pathname.replace('/rest/v1/', '')
    const all = Object.values(apps)

    if (table === 'cycles') return pgrst(init, cycle)
    if (table === 'applications') {
      if (u.searchParams.has('id')) return Response.json(all.filter((a) => inList(u, 'id').includes(a.id)))
      const stages = u.searchParams.get('stage')!.startsWith('in.') ? inList(u, 'stage') : [eq(u, 'stage')]
      return Response.json(all.filter((a) => stages.includes(a.stage)).map((a) => ({ id: a.id, status: a.status })))
    }
    if (table === 'review_assignments') {
      if (u.searchParams.has('reviewer_id')) {
        return Response.json(
          assignments
            .filter((r) => r.reviewer_id === eq(u, 'reviewer_id') && r.stage === eq(u, 'stage'))
            .map((r) => ({ application_id: r.application_id, applications: { cycle_id: CYCLE_ID, status: apps[r.application_id].status } })),
        )
      }
      return Response.json(assignments.filter((r) => inList(u, 'application_id').includes(r.application_id)))
    }
    if (table === 'pnm_group_members') {
      return Response.json(
        groupMembers
          .filter((m) => m.stage === eq(u, 'stage') && (!u.searchParams.has('group_id') || m.group_id === eq(u, 'group_id')))
          .map((m) => ({ application_id: m.application_id, pnm_groups: { cycle_id: CYCLE_ID }, applications: { status: apps[m.application_id].status } })),
      )
    }
    if (table === 'application_responses') {
      return Response.json(inList(u, 'application_id').map((id) => ({ application_id: id, answer: 'Because.', question: { id: 'q1', prompt: 'Why?', position: 1 } })))
    }
    if (table === 'documents') return Response.json(docs.filter((d) => inList(u, 'application_id').includes(d.application_id)))
    if (table === 'reviews') return Response.json([])
    throw new Error(`unexpected fetch in test: ${url}`)
  }) as typeof fetch
}

const app = (id: string, stage: string, status = 'in_progress') => ({
  id,
  applicant_id: crypto.randomUUID(),
  cycle_id: CYCLE_ID,
  pool: 'freshman',
  grad_year: 2029,
  standing: 'freshman',
  majors: 'Economics',
  minor: null,
  gpa: '3.80',
  gpa_type: 'college',
  hear_about: [],
  stage,
  status,
  submitted_at: '2026-09-02T00:00:00Z',
  first_name: 'Jo',
  last_name: 'Bruin',
  full_name: 'Jo Bruin',
  email: 'jo@ucla.edu',
  phone: '555',
})

const docsFor = (id: string, kinds = ['resume', 'name_blocked_resume', 'headshot']) =>
  kinds.map((kind) => ({
    application_id: id,
    kind,
    storage_path: `${id}/${kind}.${kind === 'headshot' ? 'jpg' : 'pdf'}`,
    sync_status: 'ready',
  }))

async function queue(who: string, stage: string, extra = '') {
  const res = await call('GET', `/api/reviews/queue?cycle_id=${CYCLE_ID}&stage=${stage}${extra}`, who)
  assert.equal(res.status, 200)
  return (await res.json()) as any[]
}

describe('GET /api/reviews/queue', () => {
  beforeEach(() => {
    clearActorCache()
    cycle = { current_stage: 'application', applications_close_at: null }
    apps = { [A1]: app(A1, 'application'), [A2]: app(A2, 'application'), [GONE]: app(GONE, 'application', 'withdrawn') }
    docs = [...docsFor(A1), ...docsFor(A2)]
    assignments = [A1, A2, GONE].map((id) => ({ application_id: id, reviewer_id: MEMBER.id, stage: 'application' }))
    groupMembers = []
    installStub()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('401 without a token, 403 for an applicant, 422 without a valid stage', async () => {
    assert.equal((await call('GET', `/api/reviews/queue?cycle_id=${CYCLE_ID}&stage=application`, null)).status, 401)
    assert.equal((await call('GET', `/api/reviews/queue?cycle_id=${CYCLE_ID}&stage=application`, APPLICANT.id)).status, 403)
    assert.equal((await call('GET', `/api/reviews/queue?cycle_id=${CYCLE_ID}&stage=nope`, MEMBER.id)).status, 422)
  })

  it('a member\'s queue is their own assignments, whoever the request names; withdrawn are left out', async () => {
    const rows = await queue(MEMBER.id, 'application', `&reviewer_id=${OTHER_MEMBER.id}`)
    assert.deepEqual(rows.map((r) => r.id).sort(), [A1, A2].sort())
    const lookup = gets.find((g) => g.pathname.endsWith('review_assignments') && g.searchParams.has('reviewer_id'))!
    assert.equal(eq(lookup, 'reviewer_id'), MEMBER.id)
    assert.deepEqual(await queue(OTHER_MEMBER.id, 'application'), [])
  })

  it('resume round, member: no name, email or phone; the blind resume; a headshot', async () => {
    const [row] = (await queue(MEMBER.id, 'application')).filter((r) => r.id === A1)
    assert.equal(row.full_name, `Candidate ${A1.slice(-4).toUpperCase()}`)
    assert.equal(row.first_name, undefined)
    assert.equal(row.email, '')
    assert.equal(row.phone, undefined)
    assert.equal(row.names_visible, false)
    assert.match(row.resume_url, new RegExp(`${A1}/name_blocked_resume\\.pdf`))
    assert.equal(row.resume_is_name_blocked, true)
    assert.match(row.headshot_url, new RegExp(`${A1}/headshot\\.jpg`))
    assert.ok(!signed.some((p) => p.endsWith('/resume.pdf')), 'the named resume is never signed for a blind round')
  })

  it('resume round, member, no blind resume uploaded: no resume at all — never the named one', async () => {
    docs = docsFor(A1, ['resume'])
    const [row] = (await queue(MEMBER.id, 'application')).filter((r) => r.id === A1)
    assert.equal(row.resume_url, '')
    assert.deepEqual(signed, [])
  })

  it('from coffee chat on, member: names, and the named resume', async () => {
    cycle.current_stage = 'coffee_chat'
    for (const a of [A1, A2]) apps[a].stage = 'coffee_chat'
    assignments = [{ application_id: A1, reviewer_id: MEMBER.id, stage: 'coffee_chat' }]
    const [row] = await queue(MEMBER.id, 'coffee_chat')
    assert.equal(row.full_name, 'Jo Bruin')
    assert.equal(row.email, 'jo@ucla.edu')
    assert.match(row.resume_url, new RegExp(`${A1}/resume\\.pdf`))
    assert.equal(row.resume_is_name_blocked, false)
  })

  it('admins see names and the named resume in the resume round', async () => {
    const rows = await queue(ADMIN.id, 'application')
    assert.deepEqual(rows.map((r) => r.id).sort(), [A1, A2].sort())
    for (const row of rows) {
      assert.equal(row.full_name, 'Jo Bruin')
      assert.match(row.resume_url, /\/resume\.pdf/)
    }
  })

  it('a document row outside its application\'s folders is not signed', async () => {
    docs = [{ application_id: A1, kind: 'name_blocked_resume', storage_path: `${A2}/name_blocked_resume.pdf`, sync_status: 'ready' }]
    const [row] = (await queue(MEMBER.id, 'application')).filter((r) => r.id === A1)
    assert.equal(row.resume_url, '')
    assert.deepEqual(signed, [])
  })

  it('a chosen group scopes the queue to that group, for members too', async () => {
    cycle.current_stage = 'coffee_chat'
    groupMembers = [
      { application_id: A1, group_id: GROUP_ID, stage: 'coffee_chat' },
      { application_id: A2, group_id: crypto.randomUUID(), stage: 'coffee_chat' },
    ]
    const rows = await queue(MEMBER.id, 'coffee_chat', `&group_id=${GROUP_ID}`)
    assert.deepEqual(rows.map((r) => r.id), [A1])
    const all = await queue(ADMIN.id, 'coffee_chat')
    assert.deepEqual(all.map((r) => r.id).sort(), [A1, A2].sort())
  })

  it('final round: every active candidate at the final gate, for any grader', async () => {
    apps[A1].stage = 'group_showcase'
    apps[A2].stage = 'final_round'
    apps[A2].status = 'rejected'
    apps[GONE].stage = 'final_round'
    const rows = await queue(OTHER_MEMBER.id, 'final_round')
    assert.deepEqual(rows.map((r) => r.id), [A1])
  })

  it('every database and storage call uses the service key', async () => {
    await queue(MEMBER.id, 'application')
    for (const h of headers) assert.equal(h.get('apikey'), SERVICE_KEY)
  })
})

describe('GET /api/reviews/mine', () => {
  beforeEach(() => {
    clearActorCache()
    installStub()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('reads the caller\'s own reviews only', async () => {
    const res = await call('GET', `/api/reviews/mine?stage=coffee_chat&reviewer_id=${OTHER_MEMBER.id}`, MEMBER.id)
    assert.equal(res.status, 200)
    const lookup = gets.find((g) => g.pathname.endsWith('/reviews'))!
    assert.equal(eq(lookup, 'reviewer_id'), MEMBER.id)
    assert.equal(eq(lookup, 'stage'), 'coffee_chat')
  })

  it('403 for an applicant', async () => {
    assert.equal((await call('GET', '/api/reviews/mine', APPLICANT.id)).status, 403)
  })
})
