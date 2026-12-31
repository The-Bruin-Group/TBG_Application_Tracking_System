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
let comparisons: { id: string; reviewer_id: string; application_a_id: string; application_b_id: string; submitted_at: string | null }[]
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
      // Two prompts: one every reviewer may read, one only a named surface may.
      return Response.json(
        inList(u, 'application_id').flatMap((id) => [
          { application_id: id, answer: 'Because.', question: { id: 'q1', prompt: 'Why?', position: 1, blind_visible: true } },
          { application_id: id, answer: 'I was in hospital in March.', question: { id: 'q2', prompt: 'Anything else?', position: 2, blind_visible: false } },
        ]),
      )
    }
    if (table === 'documents') return Response.json(docs.filter((d) => inList(u, 'application_id').includes(d.application_id)))
    if (table === 'reviews') return Response.json([])
    if (table === 'pairwise_comparisons') {
      const rows = comparisons.filter((c) => !u.searchParams.has('reviewer_id') || c.reviewer_id === eq(u, 'reviewer_id'))
      return Response.json(rows.map((c) => ({ ...c, cycle_id: CYCLE_ID, pool: 'freshman', winner_application_id: null, reason_tags: [], notes: '', assigned_at: '2026-09-03T00:00:00Z' })))
    }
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

  it('leaves out the caller’s own application', async () => {
    apps[A1].applicant_id = MEMBER.id
    assert.deepEqual((await queue(MEMBER.id, 'application')).map((a) => a.id), [A2])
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
    assert.match(row.headshot_thumb_url, new RegExp(`${A1}/headshot-thumb\\.jpg`))
    assert.equal(row.headshot_url, undefined, 'the sheet only shows small photos')
    assert.ok(!signed.some((p) => p.endsWith('/resume.pdf')), 'the named resume is never signed for a blind round')
  })

  it('resume round, member, no blind resume uploaded: no resume at all — never the named one', async () => {
    docs = docsFor(A1, ['resume'])
    const [row] = (await queue(MEMBER.id, 'application')).filter((r) => r.id === A1)
    assert.equal(row.resume_url, '')
    assert.deepEqual(signed, [])
  })

  it('resume round, member: an answer marked not blind-visible is withheld', async () => {
    // The structured fields on this surface are blinded one by one; responses
    // are an open set an admin defines, so a new prompt used to walk past that.
    const [row] = await queue(MEMBER.id, 'application')
    assert.deepEqual(row.responses.map((r: any) => r.prompt), ['Why?'])
  })

  it('from coffee chat on, the same answer is shown — blinding is what withheld it', async () => {
    cycle.current_stage = 'coffee_chat'
    assignments = assignments.map((a) => ({ ...a, stage: 'coffee_chat' }))
    apps = Object.fromEntries(Object.entries(apps).map(([id, a]) => [id, { ...(a as any), stage: 'coffee_chat' }]))
    const [row] = await queue(MEMBER.id, 'coffee_chat')
    assert.deepEqual(row.responses.map((r: any) => r.prompt), ['Why?', 'Anything else?'])
  })

  it('an admin reads every answer, names being visible to them throughout', async () => {
    const [row] = await queue(ADMIN.id, 'application')
    assert.deepEqual(row.responses.map((r: any) => r.prompt), ['Why?', 'Anything else?'])
  })

  it('a member is not shown who was accepted or moved on; an admin is', async () => {
    cycle.current_stage = 'coffee_chat'
    apps[A1] = app(A1, 'group_showcase')
    apps[A2] = app(A2, 'decision', 'accepted')
    assignments = [A1, A2].map((id) => ({ application_id: id, reviewer_id: MEMBER.id, stage: 'coffee_chat' }))
    for (const row of await queue(MEMBER.id, 'coffee_chat')) {
      assert.deepEqual([row.stage, row.status, 'phone' in row], ['coffee_chat', 'in_progress', false])
    }
    groupMembers = [A1, A2].map((id) => ({ application_id: id, stage: 'coffee_chat', group_id: GROUP_ID }))
    const seen = (await queue(ADMIN.id, 'coffee_chat')).map((r) => [r.stage, r.status]).sort()
    assert.deepEqual(seen, [['decision', 'accepted'], ['group_showcase', 'in_progress']])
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

  it('final round: a member sees nobody in it before the cycle gets there', async () => {
    cycle.current_stage = 'coffee_chat'
    apps[A1].stage = 'group_showcase'
    assert.deepEqual(await queue(OTHER_MEMBER.id, 'final_round'), [])
    assert.deepEqual((await queue(ADMIN.id, 'final_round')).map((r) => r.id), [A1])
  })

  it('final round: every active candidate, and a member cannot tell who was rejected', async () => {
    cycle.current_stage = 'group_showcase'
    apps[A1].stage = 'group_showcase'
    apps[A2].stage = 'final_round'
    apps[A2].status = 'rejected'
    apps[GONE].stage = 'final_round'
    const ids = async (who: string) => (await queue(who, 'final_round')).map((r) => r.id).sort()
    assert.deepEqual(await ids(ADMIN.id), [A1])
    assert.deepEqual(await ids(OTHER_MEMBER.id), [A1, A2].sort())

    // Deciding someone in this round moves them to Decision at once.
    apps[A2].stage = 'decision'
    assert.deepEqual(await ids(ADMIN.id), [A1])
    assert.deepEqual(await ids(OTHER_MEMBER.id), [A1, A2].sort())
  })

  it('coffee chat: a rejected candidate leaves an admin’s queue but not a member’s', async () => {
    cycle.current_stage = 'coffee_chat'
    groupMembers = [{ application_id: A1, group_id: GROUP_ID, stage: 'coffee_chat' }]
    assignments = [{ application_id: A1, reviewer_id: MEMBER.id, stage: 'coffee_chat' }]
    const before = (await queue(MEMBER.id, 'coffee_chat')).map((r) => r.id).sort()
    assert.ok(before.length > 0)
    for (const id of before) apps[id].status = 'rejected'
    assert.deepEqual((await queue(MEMBER.id, 'coffee_chat')).map((r) => r.id).sort(), before)
    const admin = (await queue(ADMIN.id, 'coffee_chat')).map((r) => r.id)
    assert.ok(before.every((id) => !admin.includes(id)))
  })

  it('keeps one order, whatever order the database returns', async () => {
    const ids = (await queue(ADMIN.id, 'application')).map((r) => r.id)
    apps = Object.fromEntries(Object.entries(apps).reverse())
    assert.deepEqual((await queue(ADMIN.id, 'application')).map((r) => r.id), ids)
    assert.deepEqual(ids, [...ids].sort())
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

describe('GET /api/pairwise/queue', () => {
  beforeEach(() => {
    clearActorCache()
    cycle = { current_stage: 'application', applications_close_at: null }
    apps = { [A1]: { ...app(A1, 'application'), cohort: 'freshman' }, [A2]: { ...app(A2, 'application'), cohort: 'freshman' } }
    docs = [...docsFor(A1), ...docsFor(A2, ['resume'])]
    comparisons = [
      { id: 'c1', reviewer_id: MEMBER.id, application_a_id: A1, application_b_id: A2, submitted_at: null },
      { id: 'c2', reviewer_id: OTHER_MEMBER.id, application_a_id: A1, application_b_id: A2, submitted_at: null },
    ]
    installStub()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  const pairwise = async (who: string, extra = '') => {
    const res = await call('GET', `/api/pairwise/queue?cycle_id=${CYCLE_ID}${extra}`, who)
    assert.equal(res.status, 200)
    return (await res.json()) as any[]
  }
  const lookup = () => gets.find((g) => g.pathname.endsWith('pairwise_comparisons'))!

  it('403 for an applicant', async () => {
    assert.equal((await call('GET', `/api/pairwise/queue?cycle_id=${CYCLE_ID}`, APPLICANT.id)).status, 403)
  })

  it('a member gets their own comparisons, whoever the request names', async () => {
    const items = await pairwise(MEMBER.id, `&reviewer_id=${OTHER_MEMBER.id}`)
    assert.deepEqual(items.map((i) => i.comparison.id), ['c1'])
    assert.equal(eq(lookup(), 'reviewer_id'), MEMBER.id)
  })

  it('an admin asks for one reviewer or everyone, capped and open-first', async () => {
    assert.deepEqual((await pairwise(ADMIN.id, `&reviewer_id=${OTHER_MEMBER.id}`)).map((i) => i.comparison.id), ['c2'])
    gets = []
    assert.equal((await pairwise(ADMIN.id)).length, 2)
    assert.equal(lookup().searchParams.has('reviewer_id'), false)
    assert.equal(lookup().searchParams.get('limit'), '1000')
    assert.match(lookup().searchParams.get('order')!, /^submitted_at\.asc\.nullsfirst/)
  })

  it('leaves out a comparison the caller is in, but not from an admin’s view', async () => {
    apps[A1].applicant_id = MEMBER.id
    assert.deepEqual(await pairwise(MEMBER.id), [])
    assert.equal((await pairwise(ADMIN.id)).length, 2)
  })

  it('candidates carry no names, for anyone', async () => {
    for (const who of [MEMBER, ADMIN]) {
      const [item] = await pairwise(who.id, who === ADMIN ? `&reviewer_id=${MEMBER.id}` : '')
      for (const side of [item.application_a, item.application_b]) {
        assert.match(side.display_code, /^Candidate [0-9A-F]{4}$/)
        for (const field of ['full_name', 'first_name', 'last_name', 'email', 'phone']) assert.equal(field in side, false, field)
      }
    }
  })

  it('withholds a non-blind-visible answer from everyone, admins included', async () => {
    // "Candidates carry no names at all, for anyone" is this queue's contract,
    // so unlike the grading queue it does not soften for an admin.
    for (const who of [MEMBER, ADMIN]) {
      const [item] = await pairwise(who.id, who === ADMIN ? `&reviewer_id=${MEMBER.id}` : '')
      for (const side of [item.application_a, item.application_b]) {
        assert.deepEqual(side.responses.map((r: any) => r.prompt), ['Why?'], `for ${who.role}`)
      }
    }
  })

  it('resume round, member: the blind resume; no blind resume means none, never the named one', async () => {
    const [item] = await pairwise(MEMBER.id)
    assert.match(item.application_a.name_blocked_resume_url, new RegExp(`${A1}/name_blocked_resume\\.pdf`))
    assert.equal(item.application_b.name_blocked_resume_url, '#')
    assert.ok(!signed.includes(`${A2}/resume.pdf`))
  })

  it('an admin falls back to the named resume when there is no blind one', async () => {
    const [item] = await pairwise(ADMIN.id, `&reviewer_id=${MEMBER.id}`)
    assert.match(item.application_b.name_blocked_resume_url, new RegExp(`${A2}/resume\\.pdf`))
  })
})
