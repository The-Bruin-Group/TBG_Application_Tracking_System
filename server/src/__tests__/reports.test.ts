import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { answerUsers, call, user } from './support/worker'

// /api/reports: the admin's overview and demographics. Who may read them, and
// the funnel math behind the demographics report — who reached each round, what
// share of the cohort that is, and how the self-reported answers split.

const ADMIN = user('admin')
const MEMBER = user('member')
const APPLICANT = user('applicant')
const USERS = [ADMIN, MEMBER, APPLICANT]
const CYCLE_ID = crypto.randomUUID()

type AppRow = { id: string; stage: string; status: string; cycle_id: string }
type DemoRow = { application_id: string; gender: string; race_ethnicity: string[]; first_gen: string; school: string }

let applications: AppRow[]
let demographics: DemoRow[]
let demographicsRead: boolean
let reads: string[]

const realFetch = globalThis.fetch

function app(id: string, stage: string, status = 'in_progress'): AppRow {
  return { id, stage, status, cycle_id: CYCLE_ID }
}

function installStub() {
  demographicsRead = false
  reads = []
  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    if (url.includes('/rest/v1/users')) return answerUsers(url, init, USERS)
    const table = new URL(url).pathname.replace('/rest/v1/', '')
    reads.push(table)
    if (table === 'applications') return Response.json(applications)
    if (table === 'demographics') {
      demographicsRead = true
      return Response.json(demographics)
    }
    throw new Error(`unexpected fetch in test: ${url}`)
  }) as typeof fetch
}

async function report() {
  const res = await call('GET', `/api/reports/demographics?cycle_id=${CYCLE_ID}`, ADMIN.id)
  assert.equal(res.status, 200)
  return res.json() as Promise<any>
}

const dimension = (body: any, name: string) => body.breakdowns.find((b: any) => b.dimension === name)

describe('/api/reports access', () => {
  beforeEach(() => {
    clearActorCache()
    installStub()
    applications = [app('x1', 'coffee_chat'), app('x2', 'application', 'rejected'), app('x3', 'application')]
    demographics = [
      { application_id: 'x1', gender: 'woman', race_ethnicity: ['asian', 'white'], first_gen: 'yes', school: 'engineering' },
      { application_id: 'x2', gender: 'man', race_ethnicity: [], first_gen: 'no', school: 'music' },
    ]
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('overview and demographics are admin only, and read nothing for anyone else', async () => {
    for (const who of [MEMBER, APPLICANT]) {
      for (const path of [`/api/reports/overview?cycle_id=${CYCLE_ID}`, `/api/reports/demographics?cycle_id=${CYCLE_ID}`]) {
        assert.equal((await call('GET', path, who.id)).status, 403, `${who.role} ${path}`)
      }
    }
    assert.deepEqual(reads, [])
  })

  it('the demographics report is counts only — no applicant id or row leaves the Worker', async () => {
    const res = await call('GET', `/api/reports/demographics?cycle_id=${CYCLE_ID}`, ADMIN.id)
    assert.equal(res.status, 200)
    const text = await res.text()
    assert.doesNotMatch(text, /x1|x2|x3|application_id/)
    const body = JSON.parse(text)
    assert.equal(body.totalApplicants, 3)
    assert.equal(body.totalDemographicsSubmitted, 2)
    const gender = dimension(body, 'Gender identity')
    assert.deepEqual(gender.by_stage.application, { woman: 1, man: 1 })
    assert.deepEqual(gender.by_stage.coffee_chat, { woman: 1 })
    const race = dimension(body, 'Race / ethnicity')
    assert.deepEqual(race.by_stage.application, { asian: 1, white: 1, undisclosed: 1 })
  })
})

describe('demographics report', () => {
  beforeEach(() => {
    clearActorCache()
    installStub()
    // Eight applied; four reached coffee chats; two the showcase; one a decision.
    applications = [
      app('a1', 'application'),
      app('a2', 'application'),
      app('a3', 'application', 'rejected'),
      app('a4', 'application', 'withdrawn'),
      app('c1', 'coffee_chat'),
      app('c2', 'coffee_chat', 'rejected'),
      app('g1', 'group_showcase'),
      app('d1', 'decision', 'accepted'),
    ]
    demographics = [
      { application_id: 'd1', gender: 'woman', race_ethnicity: ['asian'], first_gen: 'yes', school: 'engineering' },
      { application_id: 'g1', gender: 'man', race_ethnicity: ['white'], first_gen: 'no', school: 'letters_science' },
      { application_id: 'a1', gender: 'nonbinary', race_ethnicity: ['black'], first_gen: 'undisclosed', school: 'music' },
    ]
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('counts everyone who reached a round, not only those still in it', async () => {
    const body = await report()
    assert.equal(body.totalApplicants, 8)
    assert.deepEqual(body.stageCounts, {
      application: 8,
      coffee_chat: 4,
      group_showcase: 2,
      final_round: 2,
      decision: 1,
    })
  })

  it('gives Final Round the showcase cohort — one gate, one number', async () => {
    const body = await report()
    assert.equal(body.stageCounts.final_round, body.stageCounts.group_showcase)
    assert.equal(body.stageDemographicCounts.final_round, body.stageDemographicCounts.group_showcase)
    for (const b of body.breakdowns) {
      assert.deepEqual(b.by_stage.final_round, b.by_stage.group_showcase, b.dimension)
    }
  })

  it('retention is against the whole cohort; pass-through against the round before', async () => {
    const body = await report()
    assert.deepEqual(body.retentionRates, {
      application: 100,
      coffee_chat: 50,
      group_showcase: 25,
      final_round: 25,
      decision: 12.5,
    })
    assert.deepEqual(body.passThroughRates, {
      application: 100,
      coffee_chat: 50,
      group_showcase: 50,
      final_round: 100,
      decision: 50,
    })
  })

  it('splits the answers by round, carrying each applicant through every round they reached', async () => {
    const body = await report()
    assert.equal(body.totalDemographicsSubmitted, 3)
    assert.equal(body.responseRatePercentage, 37.5)
    assert.deepEqual(body.stageDemographicCounts, {
      application: 3,
      coffee_chat: 2,
      group_showcase: 2,
      final_round: 2,
      decision: 1,
    })
    const firstGen = dimension(body, 'First-generation status')
    assert.deepEqual(firstGen.by_stage.application, { yes: 1, no: 1, undisclosed: 1 })
    assert.deepEqual(firstGen.by_stage.decision, { yes: 1 })
    const school = dimension(body, 'School')
    assert.deepEqual(school.by_stage.coffee_chat, { engineering: 1, letters_science: 1 })
  })

  it('an empty cycle is all zeros with every dimension present, and reads no answers', async () => {
    applications = []
    const body = await report()
    assert.equal(body.totalApplicants, 0)
    assert.equal(body.responseRatePercentage, 0)
    assert.deepEqual(
      body.breakdowns.map((b: any) => b.dimension),
      ['Gender identity', 'Race / ethnicity', 'First-generation status', 'School'],
    )
    assert.ok(body.breakdowns.every((b: any) => Object.values(b.by_stage).every((s: any) => Object.keys(s).length === 0)))
    assert.equal(demographicsRead, false)
  })
})
