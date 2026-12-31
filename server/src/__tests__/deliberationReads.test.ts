import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { SERVICE_KEY, answerUsers, call, pgrst, user } from './support/worker'

// Stage 2d: deliberation reads, votes, and the admin's reports.

const ADMIN = user('admin')
const MEMBER = user('member')
const INACTIVE_MEMBER = user('member', false)
const APPLICANT = user('applicant')
const USERS = [ADMIN, MEMBER, INACTIVE_MEMBER, APPLICANT]

const CYCLE_ID = crypto.randomUUID()
const OTHER_CYCLE = crypto.randomUUID()
const APP_ID = crypto.randomUUID()
const APPLICANT_ACCOUNT = crypto.randomUUID()

let phase: string
let cycleStage: string
let applicantId: string
let appStage: string | null
let appStatus: string
let rpcs: { name: string; body: any }[]
let writes: { table: string; method: string; body: any }[]
let reads: URL[]
let signed: string[]
let headers: Headers[]
let headshots: { application_id: string; kind: string; storage_path: string; application: { id: string; applicant_id: string } }[]
let rpcResult: Record<string, unknown>
let notices: { application_id: string; stage: string; sent_at: string; decision: string | null }[]

const realFetch = globalThis.fetch

function installStub() {
  rpcs = []
  writes = []
  reads = []
  signed = []
  headers = []
  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method || 'GET').toUpperCase()
    headers.push(new Headers(init?.headers))
    if (url.endsWith('/storage/v1/object/sign/documents')) {
      const { paths } = JSON.parse(init!.body as string) as { paths: string[] }
      signed.push(...paths)
      return Response.json(paths.map((path) => ({ path, signedURL: `/object/sign/documents/${path}?t=1`, error: null })))
    }
    if (url.includes('/rest/v1/users')) return answerUsers(url, init, USERS)
    const rpc = url.match(/\/rest\/v1\/rpc\/([a-z_]+)/)
    if (rpc) {
      rpcs.push({ name: rpc[1], body: JSON.parse(init!.body as string) })
      return Response.json(rpcResult[rpc[1]] ?? [])
    }
    const u = new URL(url)
    const table = u.pathname.replace('/rest/v1/', '')
    if (method !== 'GET') {
      const body = JSON.parse(init!.body as string)
      writes.push({ table, method, body })
      return pgrst(init, { id: 'v1', ...body, created_at: 'x', updated_at: 'x' })
    }
    reads.push(u)
    if (table === 'applications' && u.searchParams.get('select')?.startsWith('id,stage,status')) {
      return Response.json([
        { id: 'x1', stage: 'coffee_chat', status: 'in_progress', cycle_id: CYCLE_ID },
        { id: 'x2', stage: 'application', status: 'rejected', cycle_id: CYCLE_ID },
        { id: 'x3', stage: 'application', status: 'in_progress', cycle_id: CYCLE_ID },
      ])
    }
    if (table === 'applications') {
      if (appStage === null) return pgrst(init, null)
      return pgrst(init, { id: APP_ID, applicant_id: applicantId, cycle_id: CYCLE_ID, stage: appStage, status: appStatus, cycle: { current_stage: cycleStage, current_phase: phase } })
    }
    if (table === 'documents') return Response.json(headshots)
    if (table === 'deliberation_votes') return Response.json([])
    // #165: the roster reads this round's flags; APP_ID is flagged.
    if (table === 'deliberation_flags') return Response.json([{ application_id: APP_ID }])
    if (table === 'application_notifications') return Response.json(notices)
    throw new Error(`unexpected fetch in test: ${url}`)
  }) as typeof fetch
}

describe('deliberation votes', () => {
  beforeEach(() => {
    clearActorCache()
    phase = 'grading'
    cycleStage = 'coffee_chat'
    applicantId = APPLICANT_ACCOUNT
    appStage = 'coffee_chat'
    appStatus = 'in_progress'
    rpcResult = {}
    headshots = []
    notices = [{ application_id: APP_ID, stage: 'group_showcase', sent_at: '2026-10-01T00:00:00Z', decision: null }]
    installStub()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  const vote = (who: string | null, body: Record<string, unknown> = {}) =>
    call('PUT', '/api/deliberation/votes', who, { application_id: APP_ID, stage: 'coffee_chat', vote: 'yes', ...body })

  it('401 without a token; 403 for applicants and deactivated members, with nothing written', async () => {
    assert.equal((await vote(null)).status, 401)
    assert.equal((await vote(APPLICANT.id)).status, 403)
    assert.equal((await vote(INACTIVE_MEMBER.id)).status, 403)
    assert.deepEqual(writes, [])
  })

  it('a member votes only in the deliberation phase: 409 otherwise, nothing written', async () => {
    const res = await vote(MEMBER.id)
    assert.equal(res.status, 409)
    assert.deepEqual(writes, [])
    phase = 'deliberation'
    assert.equal((await vote(MEMBER.id)).status, 200)
    assert.equal(writes.length, 1)
  })

  it('an admin votes in any phase', async () => {
    assert.equal((await vote(ADMIN.id)).status, 200)
  })

  it('the voter is always the caller and the cycle is the application\'s, whatever the body says', async () => {
    phase = 'deliberation'
    await vote(MEMBER.id, { user_id: ADMIN.id, cycle_id: OTHER_CYCLE })
    const [w] = writes
    assert.equal(w.table, 'deliberation_votes')
    assert.equal(w.body.user_id, MEMBER.id)
    assert.equal(w.body.cycle_id, CYCLE_ID)
    assert.equal(w.body.vote, 'yes')
  })

  it('anything but yes, no or null is 422, including the old 1-5 score', async () => {
    phase = 'deliberation'
    for (const bad of ['maybe', 'Yes', 1, true, undefined]) {
      assert.equal((await vote(MEMBER.id, { vote: bad, score: 4 })).status, 422, String(bad))
    }
    assert.deepEqual(writes, [])
  })

  it('null removes the vote, and no vote ever writes the old score', async () => {
    phase = 'deliberation'
    assert.equal((await vote(MEMBER.id, { vote: null })).status, 200)
    await vote(MEMBER.id, { vote: 'no', score: 4 })
    assert.deepEqual(writes.map((w) => w.body.vote), [null, 'no'])
    for (const w of writes) assert.equal('score' in w.body, false)
  })

  it('a member can’t change an earlier round’s vote; an admin can', async () => {
    phase = 'deliberation'
    cycleStage = 'group_showcase'
    assert.equal((await vote(MEMBER.id)).status, 409)
    assert.deepEqual(writes, [])
    assert.equal((await vote(ADMIN.id)).status, 200)
  })

  it('nobody votes on their own application, admins included', async () => {
    phase = 'deliberation'
    for (const who of [MEMBER, ADMIN]) {
      applicantId = who.id
      assert.equal((await vote(who.id)).status, 403)
    }
    assert.deepEqual(writes, [])
  })

  it('showcase and final round share one vote and one tally', async () => {
    phase = 'deliberation'
    cycleStage = 'group_showcase'
    await vote(MEMBER.id, { stage: 'final_round' })
    assert.equal(writes[0].body.stage, 'group_showcase')
    await call('GET', `/api/deliberation/votes/tally?cycle_id=${CYCLE_ID}&stage=final_round`, ADMIN.id)
    assert.equal(rpcs[0].body.p_stage, 'group_showcase')
  })

  it('the Decision round reads and saves the showcase votes it is settling', async () => {
    phase = 'deliberation'
    cycleStage = 'decision'
    await vote(MEMBER.id, { stage: 'decision' })
    assert.equal(writes[0].body.stage, 'group_showcase')
    await call('GET', `/api/deliberation/votes/tally?cycle_id=${CYCLE_ID}&stage=decision`, ADMIN.id)
    assert.equal(rpcs[0].body.p_stage, 'group_showcase')
  })

  it('"my votes" is scoped to the caller', async () => {
    await call('GET', `/api/deliberation/votes/mine?cycle_id=${CYCLE_ID}&user_id=${ADMIN.id}`, MEMBER.id)
    const [r] = reads.filter((u) => u.pathname.endsWith('deliberation_votes'))
    assert.equal(r.searchParams.get('user_id'), `eq.${MEMBER.id}`)
    assert.equal(r.searchParams.get('cycle_id'), `eq.${CYCLE_ID}`)
  })
})

describe('deliberation reads', () => {
  beforeEach(() => {
    clearActorCache()
    phase = 'deliberation'
    cycleStage = 'coffee_chat'
    applicantId = APPLICANT_ACCOUNT
    appStage = 'coffee_chat'
    appStatus = 'in_progress'
    headshots = []
    rpcResult = {
      batch_advance_candidates_for_actor: 1,
      get_stage_deliberation_data: { stage: 'coffee_chat', cycleId: CYCLE_ID, candidates: [{ application: { id: APP_ID } }] },
      get_candidate_deliberation_detail: {
        reviews: [{ id: 'r1' }],
        responses: [],
        resumePath: `${APP_ID}/resume.pdf`,
        nameBlockedResumePath: `${crypto.randomUUID()}/name_blocked_resume.pdf`,
      },
    }
    installStub()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('the roster and candidate detail are admin only', async () => {
    for (const path of [`/api/deliberation/roster?cycle_id=${CYCLE_ID}&stage=coffee_chat`, `/api/deliberation/candidates/${APP_ID}`]) {
      assert.equal((await call('GET', path, MEMBER.id)).status, 403, path)
    }
    assert.deepEqual(rpcs, [])
  })

  it('the roster maps final round to its cohort gate and signs headshots in their own folder only', async () => {
    headshots = [
      { application_id: APP_ID, kind: 'headshot', storage_path: `${APP_ID}/headshot.jpg`, application: { id: APP_ID, applicant_id: APPLICANT_ACCOUNT } },
    ]
    const res = await call('GET', `/api/deliberation/roster?cycle_id=${CYCLE_ID}&stage=final_round`, ADMIN.id)
    const body = (await res.json()) as any
    assert.deepEqual(rpcs[0], { name: 'get_stage_deliberation_data', body: { p_cycle: CYCLE_ID, p_stage: 'group_showcase' } })
    assert.match(body.candidates[0].application.headshot_url, new RegExp(`${APP_ID}/headshot\\.jpg`))
    assert.match(body.candidates[0].application.headshot_thumb_url, new RegExp(`${APP_ID}/headshot-thumb\\.jpg`))
    assert.equal(body.candidates[0].flagged, true, 'the roster carries the round\'s flag (#165)')
    const flagRead = reads.find((u) => u.pathname.endsWith('/deliberation_flags'))!
    assert.equal(flagRead.searchParams.get('stage'), 'eq.group_showcase', 'final round reads the showcase flags')

    assert.equal(body.candidates[0].notified_at, '2026-10-01T00:00:00Z', 'and whether this round\'s email has gone out')

    headshots[0].storage_path = `${crypto.randomUUID()}/headshot.jpg`
    signed = []
    const again = (await (await call('GET', `/api/deliberation/roster?cycle_id=${CYCLE_ID}&stage=coffee_chat`, ADMIN.id)).json()) as any
    assert.equal(again.candidates[0].application.headshot_url, undefined)
    assert.equal(again.candidates[0].application.headshot_thumb_url, undefined)
    assert.deepEqual(signed, [])
  })

  it('the roster reads all it can at once: two waits, then the signing', async () => {
    const real = globalThis.fetch
    let waiting: (() => void)[] = []
    const together: number[] = []
    // Hold each data request until everything that is going to be sent has been.
    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      const url = String(typeof input === 'string' ? input : input.url)
      if (/rpc\/get_stage|deliberation_flags|application_notifications|\/documents\?/.test(url)) {
        await new Promise<void>((resolve) => {
          waiting.push(resolve)
          setTimeout(() => {
            if (waiting.length === 0) return
            together.push(waiting.length)
            waiting.forEach((go) => go())
            waiting = []
          }, 20)
        })
      }
      return real(input, init)
    }) as typeof fetch
    assert.equal((await call('GET', `/api/deliberation/roster?cycle_id=${CYCLE_ID}&stage=coffee_chat`, ADMIN.id)).status, 200)
    assert.deepEqual(together, [2, 2])
  })

  it('the roster says what someone was told when the decision has changed since', async () => {
    const told = async (application: Record<string, unknown>, decision: string | null) => {
      rpcResult.get_stage_deliberation_data = { candidates: [{ application: { id: APP_ID, ...application } }] }
      notices = [{ application_id: APP_ID, stage: 'application', sent_at: '2026-10-01T00:00:00Z', decision }]
      const body = (await (await call('GET', `/api/deliberation/roster?cycle_id=${CYCLE_ID}&stage=application`, ADMIN.id)).json()) as any
      return [body.candidates[0].notified_at, body.candidates[0].told_decision]
    }
    const at = '2026-10-01T00:00:00Z'
    assert.deepEqual(await told({ stage: 'coffee_chat', status: 'in_progress' }, 'advancing'), [at, null])
    assert.deepEqual(await told({ stage: 'coffee_chat', status: 'rejected' }, 'advancing'), [null, 'advancing'])
    assert.deepEqual(await told({ stage: 'application', status: 'in_progress' }, 'rejected'), [null, 'rejected'], 'reset, not decided again yet')
    assert.deepEqual(await told({ stage: 'application', status: 'rejected' }, null), [at, null], 'unknown counts as told')
  })

  it('candidate detail signs the resumes in the application\'s folders and no others', async () => {
    const res = await call('GET', `/api/deliberation/candidates/${APP_ID}`, ADMIN.id)
    const body = (await res.json()) as any
    assert.match(body.resumeUrl, new RegExp(`${APP_ID}/resume\\.pdf`))
    assert.equal(body.nameBlockedResumeUrl, null, 'a path outside the application\'s folders is not signed')
    assert.deepEqual(body.reviews, [{ id: 'r1' }])
  })

  it('the Decision round lists the showcase, with its scores and flags', async () => {
    const res = await call('GET', `/api/deliberation/roster?cycle_id=${CYCLE_ID}&stage=decision`, ADMIN.id)
    assert.equal(res.status, 200)
    assert.deepEqual(rpcs[0], { name: 'get_stage_deliberation_data', body: { p_cycle: CYCLE_ID, p_stage: 'group_showcase' } })
    const flagRead = reads.find((u) => u.pathname.endsWith('/deliberation_flags'))!
    assert.equal(flagRead.searchParams.get('stage'), 'eq.group_showcase')
  })

  it('the vote tally is for admins, never members', async () => {
    assert.equal((await call('GET', `/api/deliberation/votes/tally?cycle_id=${CYCLE_ID}&stage=coffee_chat`, APPLICANT.id)).status, 403)
    assert.equal((await call('GET', `/api/deliberation/votes/tally?cycle_id=${CYCLE_ID}&stage=coffee_chat`, MEMBER.id)).status, 403)
    assert.deepEqual(rpcs, [])
    assert.equal((await call('GET', `/api/deliberation/votes/tally?cycle_id=${CYCLE_ID}&stage=coffee_chat`, ADMIN.id)).status, 200)
    assert.deepEqual(rpcs, [{ name: 'deliberation_vote_tally', body: { p_cycle: CYCLE_ID, p_stage: 'coffee_chat' } }])
  })

  const advance = (from_stage?: string, who = ADMIN) =>
    call('POST', `/api/deliberation/candidates/${APP_ID}/advance`, who.id, { ...(from_stage ? { from_stage } : {}), seen: { [APP_ID]: { stage: 'coffee_chat', status: 'in_progress' } } })

  it('advancing one candidate goes to the round after the one named, never the one after where they are', async () => {
    appStage = 'group_showcase'
    const res = await advance('coffee_chat')
    assert.deepEqual(await res.json(), { stage: 'group_showcase' })
    assert.deepEqual(rpcs, [{
      name: 'batch_advance_candidates_for_actor',
      body: { p_app_ids: [APP_ID], p_target_stage: 'group_showcase', p_actor: ADMIN.id, p_from_stage: 'coffee_chat', p_seen: { [APP_ID]: 'coffee_chat/in_progress' } },
    }])

    rpcs = []
    assert.deepEqual(await (await advance('decision')).json(), { stage: null })
    assert.equal((await advance()).status, 422, 'the round is required')
    assert.equal((await advance('coffee_chat', MEMBER)).status, 403)
    assert.deepEqual(rpcs, [])
  })

  it('advancing someone who has already moved on or withdrawn is a 409 that says which', async () => {
    rpcResult.batch_advance_candidates_for_actor = 0
    appStage = 'group_showcase'
    const moved = await advance('coffee_chat')
    assert.equal(moved.status, 409)
    assert.deepEqual(await moved.json(), { detail: 'They are now in the Group Showcase round.' })

    appStatus = 'withdrawn'
    const withdrawn = await advance('coffee_chat')
    assert.equal(withdrawn.status, 409)
    assert.deepEqual(await withdrawn.json(), { detail: 'They have withdrawn.' })
  })

  it('rejecting someone another admin has just decided is a 409, unless they are rejected already', async () => {
    rpcResult.batch_set_candidate_status_for_actor = 0
    const reject = () =>
      call('POST', '/api/deliberation/status', ADMIN.id, {
        app_ids: [APP_ID], status: 'rejected', round: 'coffee_chat', seen: { [APP_ID]: { stage: 'coffee_chat', status: 'in_progress' } },
      })
    appStage = 'group_showcase'
    const moved = await reject()
    assert.equal(moved.status, 409)
    assert.deepEqual(await moved.json(), { detail: 'They are now in the Group Showcase round.' })

    appStatus = 'accepted'
    assert.deepEqual(await (await reject()).json(), { detail: 'Someone else has already accepted them.' })
    appStatus = 'rejected'
    assert.equal((await reject()).status, 200)
  })

  it('advancing an application that no longer exists is 404', async () => {
    rpcResult.batch_advance_candidates_for_actor = 0
    appStage = null
    assert.equal((await advance('coffee_chat')).status, 404)
  })

  it('every database and storage call uses the service key', async () => {
    await call('GET', `/api/deliberation/candidates/${APP_ID}`, ADMIN.id)
    for (const h of headers) assert.equal(h.get('apikey'), SERVICE_KEY)
  })
})

describe('/api/reports', () => {
  beforeEach(() => {
    clearActorCache()
    installStub()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('the overview is admin only, and reads nothing for anyone else', async () => {
    for (const who of [MEMBER, APPLICANT]) {
      assert.equal((await call('GET', `/api/reports/overview?cycle_id=${CYCLE_ID}`, who.id)).status, 403, who.role)
    }
    assert.deepEqual(reads, [])
  })

  it('the demographics report is gone', async () => {
    assert.equal((await call('GET', `/api/reports/demographics?cycle_id=${CYCLE_ID}`, ADMIN.id)).status, 404)
  })
})
