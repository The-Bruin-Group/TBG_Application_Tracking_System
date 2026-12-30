import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { answerUsers, call, eqFilter, pgrst, pgrstError, user } from './support/worker'

const ADMIN = user('admin')
const MEMBER = user('member')
const APPLICANT = user('applicant')
const CYCLE = crypto.randomUUID()
const MY_APP = crypto.randomUUID()
const OTHER_APP = crypto.randomUUID()
const [FREE, BUSY, PAST, MAKEUP, SOON] = Array.from({ length: 5 }, () => crypto.randomUUID())
const START = Date.now()
const at = (hours: number) => new Date(START + hours * 3_600_000).toISOString()

let cycle: Record<string, unknown>
let app: { id: string; stage: string; status: string } | null
let mineIs: string | null
let checkedIn: boolean
let noSessions: boolean
let drawn: string[]
let otherStatus: string
let writeError: { code: string; message: string } | null
let writes: { method: string; url: string; body: any }[]
const realFetch = globalThis.fetch

const sessions = () => {
  const session = (id: string, hours: number, apps: string[], is_makeup = false) => ({
    id, is_makeup, starts_at: at(hours), minutes: 60, location: 'Room A',
    pnm_groups: drawn.includes(id) ? [{ id: 'g' }] : [],
    session_signups: [...apps, ...(mineIs === id ? [MY_APP] : [])].map((a) => ({
      application_id: a, applications: { full_name: `Name ${a.slice(0, 4)}`, status: a === OTHER_APP ? otherStatus : 'in_progress' },
    })),
  })
  return [
    session(PAST, -3, []),
    session(SOON, 5, []),
    session(FREE, 48, [OTHER_APP]),
    session(BUSY, 49, Array.from({ length: 60 }, () => crypto.randomUUID())),
    session(MAKEUP, 72, [], true),
  ]
}
const mine = async (who: { id: string } = APPLICANT): Promise<any> =>
  (await call('GET', `/api/sessions/mine?cycle_id=${CYCLE}`, who.id)).json()
const ids = (rows: { id: string }[]) => rows.map((r) => r.id)
const KIND = { cycle_id: CYCLE, stage: 'coffee_chat', is_makeup: false }
const SESSION = { ...KIND, starts_at: at(24), minutes: 60, location: ' Room A ' }

describe('sessions', () => {
  beforeEach(() => {
    clearActorCache()
    cycle = { current_stage: 'coffee_chat', coffee_chats_open: true, makeups_open: true, showcases_open: false }
    app = { id: MY_APP, stage: 'coffee_chat', status: 'in_progress' }
    mineIs = null
    checkedIn = false
    noSessions = false
    drawn = []
    writeError = null
    otherStatus = 'in_progress'
    writes = []
    globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.url
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.includes('/rest/v1/users')) return answerUsers(url, init, [ADMIN, MEMBER, APPLICANT])
      if (method !== 'GET') {
        writes.push({ method, url, body: init?.body ? JSON.parse(init.body as string) : null })
        if (writeError) return pgrstError(400, writeError)
        return url.includes('select=id') ? pgrst(init, [{ id: FREE }]) : new Response(null, { status: 204 })
      }
      if (url.includes('/rest/v1/cycles')) return pgrst(init, cycle)
      if (url.includes('/rest/v1/round_sessions')) return pgrst(init, noSessions ? [] : sessions())
      if (url.includes('/rest/v1/round_attendance')) return pgrst(init, checkedIn ? { id: 'x' } : null)
      if (url.includes('/rest/v1/applications')) {
        if (eqFilter(url, 'applicant_id')) return pgrst(init, eqFilter(url, 'applicant_id') === APPLICANT.id ? app : null)
        return pgrst(init, [
          { id: OTHER_APP, full_name: 'Signed up', status: 'in_progress' },
          { id: crypto.randomUUID(), full_name: 'Not yet', status: 'in_progress' },
          { id: crypto.randomUUID(), full_name: 'Gone', status: 'rejected' },
        ])
      }
      return pgrst(init, null)
    }) as typeof fetch
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('setting up sessions and placing others is admin only', async () => {
    for (const who of [MEMBER, APPLICANT]) {
      for (const [method, path, body] of [
        ['GET', `?cycle_id=${CYCLE}&stage=coffee_chat`, undefined],
        ['POST', '', SESSION],
        ['PATCH', `/${FREE}`, { location: '' }],
        ['DELETE', `/${FREE}`, undefined],
        ['PUT', '/open', { ...KIND, open: true }],
        ['PUT', '/signup', { application_id: OTHER_APP, session_id: FREE }],
      ] as const) {
        assert.equal((await call(method, `/api/sessions${path}`, who.id, body)).status, 403, `${method} ${path}`)
      }
    }
    assert.equal(writes.length, 0)
  })

  it('an admin sees who is out but still on one, and how', async () => {
    for (const [status, gone] of [['in_progress', null], ['rejected', 'rejected'], ['withdrawn', 'withdrawn']] as const) {
      otherStatus = status
      const body: any = await (await call('GET', `/api/sessions?cycle_id=${CYCLE}&stage=coffee_chat`, ADMIN.id)).json()
      const person = body.sessions.flatMap((s: any) => s.applicants).find((a: any) => a.application_id === OTHER_APP)
      assert.equal(person.gone, gone)
    }
  })

  it('an admin sees who picked each session and who has yet to', async () => {
    const got: any = await (await call('GET', `/api/sessions?cycle_id=${CYCLE}&stage=coffee_chat`, ADMIN.id)).json()
    assert.deepEqual([got.open, got.makeups_open], [true, true])
    assert.deepEqual(ids(got.sessions.find((s: any) => s.id === FREE).applicants.map((a: any) => ({ id: a.application_id }))), [OTHER_APP])
    assert.deepEqual(got.unsigned.map((a: any) => a.full_name), ['Not yet'])
  })

  it('an applicant is offered both kinds, however many have picked them, and learns nothing about anyone else', async () => {
    const got = await mine()
    assert.deepEqual([got.open, got.signup, ids(got.sessions)], [true, null, [SOON, FREE, BUSY, MAKEUP]])
    assert.deepEqual(Object.keys(got.sessions[0]).sort(), ['id', 'is_makeup', 'location', 'minutes', 'starts_at'])
    assert.ok(!JSON.stringify(got).includes(OTHER_APP))
  })

  it('each kind shows only while it is open', async () => {
    cycle.coffee_chats_open = false
    assert.deepEqual(ids((await mine()).sessions), [MAKEUP])
    cycle.makeups_open = false
    const got = await mine()
    assert.deepEqual([got.open, got.sessions], [false, []])
  })

  it('a decision not announced yet looks the same as none, and signs up the same', async () => {
    for (const [id, checked] of [[PAST, true], [PAST, false], [null, false]] as const) {
      mineIs = id
      checkedIn = checked
      for (const open of [false, true]) {
        cycle.makeups_open = cycle.coffee_chats_open = open
        app = { id: MY_APP, stage: 'coffee_chat', status: 'in_progress' }
        const undecided = await mine()
        // Rejected, and advanced to the next round before the cycle is there.
        for (const decided of [{ status: 'rejected' }, { stage: 'group_showcase' }]) {
          app = { id: MY_APP, stage: 'coffee_chat', status: 'in_progress', ...decided }
          assert.deepEqual(await mine(), undecided, `${id} ${checked} ${open} ${JSON.stringify(decided)}`)
        }
      }
    }
    app = { id: MY_APP, stage: 'coffee_chat', status: 'rejected' }
    assert.equal((await call('PUT', '/api/sessions/mine', APPLICANT.id, { cycle_id: CYCLE, session_id: FREE })).status, 204)
    assert.equal(writes.length, 1)
  })

  it('what they can change depends on the session they have', async () => {
    const state = async (id: string) => {
      mineIs = id
      const got = await mine()
      return [got.signup.id, got.can_change, got.missed, ids(got.sessions)]
    }
    assert.deepEqual(await state(FREE), [FREE, true, false, [SOON, BUSY, MAKEUP]])
    assert.deepEqual(await state(SOON), [SOON, false, false, []])
    assert.deepEqual(await state(PAST), [PAST, false, true, [MAKEUP]])
    checkedIn = true
    assert.deepEqual(await state(PAST), [PAST, false, false, []])
  })

  it('a session whose groups are drawn takes nobody new and lets nobody go', async () => {
    drawn = [FREE]
    assert.deepEqual(ids((await mine()).sessions), [SOON, BUSY, MAKEUP])
    mineIs = FREE
    const got = await mine()
    assert.deepEqual([got.can_change, got.sessions], [false, []])
    // Missing one that was drawn still leaves the make-ups.
    drawn = [PAST]
    mineIs = PAST
    assert.deepEqual(ids((await mine()).sessions), [MAKEUP])
  })

  it('shows nothing out of the round, or in a round without sessions', async () => {
    for (const change of [{ stage: 'application' }, { status: 'withdrawn' }]) {
      app = { id: MY_APP, stage: 'coffee_chat', status: 'in_progress', ...change }
      assert.equal(await mine(), null, JSON.stringify(change))
    }
    assert.equal(await mine(MEMBER), null)
    app = { id: MY_APP, stage: 'coffee_chat', status: 'in_progress' }
    noSessions = true
    assert.equal(await mine(), null)
  })

  it("an applicant signs up only themselves, under the applicant's rules; an admin, anyone", async () => {
    const own = { cycle_id: CYCLE, session_id: FREE, application_id: OTHER_APP, p_self: false }
    assert.equal((await call('PUT', '/api/sessions/mine', APPLICANT.id, own)).status, 204)
    assert.match(writes[0].url, /rpc\/set_session_signup_for_actor/)
    assert.deepEqual(writes[0].body, { p_application: MY_APP, p_session: FREE, p_actor: APPLICANT.id, p_self: true })
    await call('PUT', '/api/sessions/signup', ADMIN.id, { application_id: OTHER_APP, session_id: null })
    assert.deepEqual(writes[1].body, { p_application: OTHER_APP, p_session: null, p_actor: ADMIN.id, p_self: false })

    writeError = { code: 'P0001', message: 'That session is no longer available. Pick another.' }
    const refused = await call('PUT', '/api/sessions/mine', APPLICANT.id, own)
    assert.deepEqual([refused.status, await refused.json()], [422, { detail: writeError.message }])
  })

  it('sessions are added in their own round, in the future, and only coffee chats have make-ups', async () => {
    const add = async (over = {}) => (await call('POST', '/api/sessions', ADMIN.id, { ...SESSION, ...over })).status
    assert.equal(await add(), 204)
    assert.deepEqual(writes[0].body, { ...SESSION, location: 'Room A' })
    assert.equal(await add({ starts_at: at(-1) }), 422)
    assert.equal(await add({ stage: 'group_showcase' }), 409)
    assert.equal(await add({ stage: 'group_showcase', is_makeup: true }), 422)
    assert.equal(writes.length, 1)
  })

  it('each kind opens with its own switch', async () => {
    const open = (over = {}) => call('PUT', '/api/sessions/open', ADMIN.id, { ...KIND, open: true, ...over })
    await open()
    await open({ is_makeup: true })
    cycle.current_stage = 'group_showcase'
    await open({ stage: 'group_showcase' })
    assert.deepEqual(writes.map((w) => w.body), [{ coffee_chats_open: true }, { makeups_open: true }, { showcases_open: true }])
    // A past round's can still be closed, not opened.
    assert.equal((await open()).status, 409)
    assert.equal((await open({ open: false })).status, 204)
  })

  it('a session can move place, and is not deleted under anyone', async () => {
    assert.equal((await call('PATCH', `/api/sessions/${FREE}`, ADMIN.id, { location: ' B ' })).status, 204)
    assert.deepEqual(writes[0].body, { location: 'B' })
    writeError = { code: '23503', message: 'violates foreign key' }
    assert.equal((await call('DELETE', `/api/sessions/${FREE}`, ADMIN.id)).status, 409)
  })
})
