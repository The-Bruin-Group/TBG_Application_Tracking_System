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
const [FREE, FULL, PAST, MINE] = Array.from({ length: 4 }, () => crypto.randomUUID())
const START = Date.now()
const at = (hours: number) => new Date(START + hours * 3_600_000).toISOString()

let cycle: { current_stage: string; interviews_open: boolean }
let app: { id: string; stage: string; status: string } | null
let booked: string | null
let otherStatus: string
let writeError: { code: string; message: string } | null
let writes: { method: string; url: string; body: any }[]
const realFetch = globalThis.fetch

const slots = () => {
  const slot = (id: string, hours: number, capacity: number, apps: string[]) => ({
    id, starts_at: at(hours), minutes: 30, location: 'Room A', capacity,
    interview_bookings: apps.map((a) => ({
      application_id: a, applications: { full_name: `Name ${a.slice(0, 4)}`, status: a === OTHER_APP ? otherStatus : 'in_progress' },
      interview_interviewers: [
        { user_id: MEMBER.id, users: { full_name: 'Mel' } },
        { user_id: ADMIN.id, users: { full_name: 'Ada' } },
      ],
    })),
  })
  return [
    slot(PAST, -1, 5, []),
    slot(FREE, 48, 2, [OTHER_APP]),
    slot(FULL, 49, 1, [crypto.randomUUID()]),
    slot(MINE, 50, 1, booked ? [booked] : []),
  ]
}
const mine = (who: { id: string } = APPLICANT) => call('GET', `/api/interviews/mine?cycle_id=${CYCLE}`, who.id)
const SLOTS = { cycle_id: CYCLE, starts_at: [at(24), at(25)], minutes: 30, location: ' Room A ', capacity: 2 }

describe('interviews', () => {
  beforeEach(() => {
    clearActorCache()
    cycle = { current_stage: 'group_showcase', interviews_open: true }
    app = { id: MY_APP, stage: 'group_showcase', status: 'in_progress' }
    booked = MY_APP
    writeError = null
    otherStatus = 'in_progress'
    writes = []
    globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.url
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.includes('/rest/v1/users')) return answerUsers(url, init, [ADMIN, MEMBER, APPLICANT])
      if (method !== 'GET') {
        writes.push({ method, url, body: init?.body ? JSON.parse(init.body as string) : null })
        return writeError ? pgrstError(400, writeError) : new Response(null, { status: 204 })
      }
      if (url.includes('/rest/v1/cycles')) return pgrst(init, cycle)
      if (url.includes('/rest/v1/interview_slots')) return pgrst(init, slots())
      if (url.includes('/rest/v1/applications')) {
        if (eqFilter(url, 'applicant_id')) return pgrst(init, eqFilter(url, 'applicant_id') === APPLICANT.id ? app : null)
        return pgrst(init, [
          { id: MY_APP, full_name: 'Me', status: 'in_progress' },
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

  it('setting up times and booking for others is admin only', async () => {
    for (const who of [MEMBER, APPLICANT]) {
      for (const [method, path, body] of [
        ['GET', `?cycle_id=${CYCLE}`, undefined],
        ['POST', '/slots', SLOTS],
        ['DELETE', `/slots/${FREE}`, undefined],
        ['PUT', '/open', { cycle_id: CYCLE, open: true }],
        ['PUT', '/booking', { application_id: OTHER_APP, slot_id: FREE }],
      ] as const) {
        assert.equal((await call(method, `/api/interviews${path}`, who.id, body)).status, 403, `${method} ${path}`)
      }
    }
    assert.equal(writes.length, 0)
  })

  it('an admin sees each booking and who has yet to book', async () => {
    const res: any = await (await call('GET', `/api/interviews?cycle_id=${CYCLE}`, ADMIN.id)).json()
    assert.equal(res.open, true)
    assert.deepEqual(res.slots.find((s: any) => s.id === MINE).applicants.map((a: any) => a.application_id), [MY_APP])
    assert.deepEqual(res.unbooked.map((a: any) => a.full_name), ['Not yet'])
  })

  it('an admin sees who is out but still on one, and how', async () => {
    for (const [status, gone] of [['in_progress', null], ['rejected', 'rejected'], ['withdrawn', 'withdrawn']] as const) {
      otherStatus = status
      const body: any = await (await call('GET', `/api/interviews?cycle_id=${CYCLE}`, ADMIN.id)).json()
      const person = body.slots.flatMap((s: any) => s.applicants).find((a: any) => a.application_id === OTHER_APP)
      assert.equal(person.gone, gone)
    }
    // Members never hear that someone withdrew: they are just not there.
    otherStatus = 'withdrawn'
    const booked: any = await (await call('GET', `/api/interviews/booked?cycle_id=${CYCLE}`, MEMBER.id)).json()
    assert.ok(booked.interviews.length > 0)
    assert.ok(!booked.interviews.some((i: any) => i.application_id === OTHER_APP))
  })

  it('an applicant sees free times and their own, and nothing about anyone else', async () => {
    const body = await (await mine()).json()
    const shown = ({ id, starts_at, minutes, location }: any) => ({ id, starts_at: starts_at.slice(0, 16), minutes, location })
    const [, free, , own] = slots()
    const got: any = body
    assert.deepEqual(got.slots.map(shown), [shown(free)])
    assert.deepEqual(shown(got.booking), shown(own))
    assert.deepEqual(Object.keys(got.slots[0]).sort(), ['id', 'location', 'minutes', 'starts_at'])
    assert.ok(!JSON.stringify(got).includes(OTHER_APP))
    assert.ok(!JSON.stringify(got).includes('Mel'))
  })

  it('closing sign-up hides the times but not their own interview', async () => {
    cycle.interviews_open = false
    const got: any = await (await mine()).json()
    assert.deepEqual([got.open, got.slots.length, got.booking.id], [false, 0, MINE])
  })

  it('shows nothing before the final round, or to someone out of it', async () => {
    const nothing = { open: false, booking: null, slots: [] }
    cycle.current_stage = 'coffee_chat'
    assert.deepEqual(await (await mine()).json(), nothing)
    cycle.current_stage = 'group_showcase'
    for (const change of [{ stage: 'coffee_chat' }, { status: 'withdrawn' }]) {
      app = { id: MY_APP, stage: 'group_showcase', status: 'in_progress', ...change }
      assert.deepEqual(await (await mine()).json(), nothing, JSON.stringify(change))
    }
    assert.deepEqual(await (await mine(MEMBER)).json(), nothing)
  })

  it('a decision not announced yet looks the same as none, and books the same', async () => {
    for (const who of [MY_APP, null]) {
      booked = who
      for (const open of [false, true]) {
        cycle.interviews_open = open
        app = { id: MY_APP, stage: 'group_showcase', status: 'in_progress' }
        const undecided = await (await mine()).json()
        // The final round's decisions move them to 'decision' too.
        for (const status of ['rejected', 'accepted']) {
          app = { id: MY_APP, stage: 'decision', status }
          assert.deepEqual(await (await mine()).json(), undecided, `${who} ${open} ${status}`)
        }
      }
    }
    assert.equal((await call('PUT', '/api/interviews/mine', APPLICANT.id, { cycle_id: CYCLE, slot_id: FREE })).status, 204)
    assert.equal(writes.length, 1)
  })

  it("an applicant books only their own application, under the applicant's rules", async () => {
    const res = await call('PUT', '/api/interviews/mine', APPLICANT.id, {
      cycle_id: CYCLE, slot_id: FREE, application_id: OTHER_APP, p_self: false,
    })
    assert.equal(res.status, 204)
    assert.match(writes[0].url, /rpc\/set_interview_booking_for_actor/)
    assert.deepEqual(writes[0].body, { p_application: MY_APP, p_slot: FREE, p_actor: APPLICANT.id, p_self: true })

    app = null
    assert.equal((await call('PUT', '/api/interviews/mine', APPLICANT.id, { cycle_id: CYCLE, slot_id: FREE })).status, 404)
    assert.equal(writes.length, 1)
  })

  it('an admin books for anyone, and a refusal keeps its words', async () => {
    const body = { application_id: OTHER_APP, slot_id: null }
    assert.equal((await call('PUT', '/api/interviews/booking', ADMIN.id, body)).status, 204)
    assert.deepEqual(writes[0].body, { p_application: OTHER_APP, p_slot: null, p_actor: ADMIN.id, p_self: false })
    writeError = { code: 'P0001', message: 'That time was just taken. Pick another.' }
    const refused = await call('PUT', '/api/interviews/booking', ADMIN.id, body)
    assert.equal(refused.status, 422)
    assert.deepEqual(await refused.json(), { detail: writeError.message })
  })

  it('times are added together, in the future, during the final round', async () => {
    const add = (over = {}) => call('POST', '/api/interviews/slots', ADMIN.id, { ...SLOTS, ...over })
    // 204, not 201: the client reads any other success as JSON.
    assert.equal((await add()).status, 204)
    assert.deepEqual(writes[0].body, SLOTS.starts_at.map((starts_at) => ({
      cycle_id: CYCLE, minutes: 30, location: 'Room A', capacity: 2, starts_at,
    })))
    assert.equal((await add({ starts_at: [at(24), at(-1)] })).status, 422)
    assert.equal((await add({ starts_at: [] })).status, 422)
    assert.equal((await add({ capacity: 0 })).status, 422)
    cycle.current_stage = 'coffee_chat'
    assert.equal((await add()).status, 409)
    assert.equal(writes.length, 1)
    cycle.current_stage = 'group_showcase'
    writeError = { code: '23505', message: 'duplicate key' }
    assert.equal((await add()).status, 409)
  })

  it('a booked time is not deleted', async () => {
    assert.equal((await call('DELETE', `/api/interviews/slots/${FREE}`, ADMIN.id)).status, 204)
    writeError = { code: '23503', message: 'violates foreign key' }
    assert.equal((await call('DELETE', `/api/interviews/slots/${FREE}`, ADMIN.id)).status, 409)
  })

  it('staff see each booked interview and who is on it, in the final round only', async () => {
    const booked = async (who: { id: string }) => call('GET', `/api/interviews/booked?cycle_id=${CYCLE}`, who.id)
    assert.equal((await booked(APPLICANT)).status, 403)
    const got: any = await (await booked(MEMBER)).json()
    const own = got.interviews.find((i: any) => i.application_id === MY_APP)
    assert.equal(own.slot_id, MINE)
    assert.deepEqual(own.interviewers.map((i: any) => i.full_name), ['Ada', 'Mel'])
    cycle.current_stage = 'decision'
    assert.deepEqual(((await (await booked(MEMBER)).json()) as any).interviews, [])
  })

  it('members pick up and drop only for themselves; admins, for anyone', async () => {
    const put = (who: { id: string }, over = {}) =>
      call('PUT', '/api/interviews/interviewers', who.id, { application_id: MY_APP, slot_id: MINE, on: true, ...over })
    const sent = (p_user: string, p_on: boolean, p_self: boolean) =>
      ({ p_application: MY_APP, p_slot: MINE, p_user, p_on, p_self })
    assert.equal((await put(APPLICANT)).status, 403)
    assert.equal((await put(MEMBER, { user_id: ADMIN.id })).status, 403)
    assert.equal((await put(MEMBER, { user_id: ADMIN.id, on: false })).status, 403)
    assert.equal(writes.length, 0)

    assert.equal((await put(MEMBER)).status, 204)
    assert.equal((await put(MEMBER, { on: false })).status, 204)
    assert.equal((await put(ADMIN, { user_id: MEMBER.id })).status, 204)
    assert.match(writes[0].url, /rpc\/set_interviewer$/)
    assert.deepEqual(writes.map((w) => w.body), [
      sent(MEMBER.id, true, true), sent(MEMBER.id, false, true), sent(MEMBER.id, true, false),
    ])
  })

  it('nobody picks up their own interview', async () => {
    const stub = globalThis.fetch
    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.url
      return url.includes('/rest/v1/applications') ? Response.json([{ id: MY_APP }]) : stub(input, init)
    }) as typeof fetch
    const res = await call('PUT', '/api/interviews/interviewers', MEMBER.id, { application_id: MY_APP, slot_id: MINE, on: true })
    assert.equal(res.status, 403)
    assert.equal(writes.length, 0)
  })

  it('sign-up opens in the final round only, and can always be closed', async () => {
    const open = (value: boolean) => call('PUT', '/api/interviews/open', ADMIN.id, { cycle_id: CYCLE, open: value })
    assert.equal((await open(true)).status, 204)
    assert.deepEqual(writes[0].body, { interviews_open: true })
    cycle.current_stage = 'decision'
    assert.equal((await open(true)).status, 409)
    assert.equal((await open(false)).status, 204)
  })
})
