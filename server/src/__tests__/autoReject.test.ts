import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../index'
import {
  AUTO_REJECT_NOTE_PREFIX,
  applicantFacingStatus,
  autoRejectByCohort,
} from '../data/autoReject'
import type { Bindings } from '../types'

/** #171: juniors and seniors are rejected at intake, and decisions stay hidden until Decision. */

const ENV = {
  SUPABASE_URL: 'https://stub.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
  SUPABASE_ANON_KEY: 'anon-key',
  ALLOWED_ORIGINS: '',
} as unknown as Bindings

const realFetch = globalThis.fetch
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })

interface Rpc { name: string; body: any }

/** PostgREST for the helper: `rows` is what the cohort read returns. */
function stub(rows: { id: string; cohort: string; stage: string; status: string }[], opts: { rpcFails?: boolean } = {}) {
  const rpcs: Rpc[] = []
  let fetches = 0
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    fetches += 1
    const url = typeof input === 'string' ? input : input.url
    const rpc = url.match(/\/rest\/v1\/rpc\/([a-z_]+)/)
    if (rpc) {
      if (opts.rpcFails) return json({ message: 'boom' }, 500)
      const body = JSON.parse(init!.body as string)
      rpcs.push({ name: rpc[1], body })
      return json(body.p_app_ids.length)
    }
    if (url.includes('/rest/v1/applications')) return json(rows)
    return json([])
  }) as typeof fetch
  return { rpcs, fetches: () => fetches }
}

describe('autoRejectByCohort', () => {
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('rejects juniors and seniors, one audited call per cohort with no actor', async () => {
    const { rpcs } = stub([
      { id: 'j1', cohort: 'junior', stage: 'application', status: 'in_progress' },
      { id: 'j2', cohort: 'junior', stage: 'application', status: 'in_progress' },
      { id: 's1', cohort: 'senior', stage: 'application', status: 'in_progress' },
      { id: 'f1', cohort: 'freshman', stage: 'application', status: 'in_progress' },
      { id: 'o1', cohort: 'sophomore', stage: 'application', status: 'in_progress' },
      { id: 't1', cohort: 'junior_transfer', stage: 'application', status: 'in_progress' },
    ])
    const n = await autoRejectByCohort(ENV, ['j1', 'j2', 's1', 'f1', 'o1', 't1'])
    assert.equal(n, 3)
    assert.deepEqual(
      rpcs.map((r) => r.body).sort((a, b) => a.p_note.localeCompare(b.p_note)),
      [
        { p_app_ids: ['j1', 'j2'], p_status: 'rejected', p_note: `${AUTO_REJECT_NOTE_PREFIX} junior cohort`, p_actor: null },
        { p_app_ids: ['s1'], p_status: 'rejected', p_note: `${AUTO_REJECT_NOTE_PREFIX} senior cohort`, p_actor: null },
      ],
    )
    assert.ok(rpcs.every((r) => r.name === 'batch_set_candidate_status_for_actor'))
  })

  it('leaves junior transfers for the room', async () => {
    const { rpcs } = stub([{ id: 't1', cohort: 'junior_transfer', stage: 'application', status: 'in_progress' }])
    assert.equal(await autoRejectByCohort(ENV, ['t1']), 0)
    assert.equal(rpcs.length, 0)
  })

  it('touches only rows still open in the application round', async () => {
    const { rpcs } = stub([
      { id: 'a', cohort: 'senior', stage: 'application', status: 'withdrawn' },
      { id: 'b', cohort: 'senior', stage: 'coffee_chat', status: 'in_progress' },
    ])
    assert.equal(await autoRejectByCohort(ENV, ['a', 'b']), 0)
    assert.equal(rpcs.length, 0)
  })

  it('asks the database nothing for an empty list', async () => {
    const s = stub([])
    assert.equal(await autoRejectByCohort(ENV, []), 0)
    assert.equal(s.fetches(), 0)
  })

  it('fails safe: an error leaves the application open and is not thrown', async () => {
    stub([{ id: 's1', cohort: 'senior', stage: 'application', status: 'in_progress' }], { rpcFails: true })
    const errors: unknown[] = []
    const realError = console.error
    console.error = (...a: unknown[]) => void errors.push(a)
    try {
      assert.equal(await autoRejectByCohort(ENV, ['s1']), 0)
    } finally {
      console.error = realError
    }
    assert.equal(errors.length, 1)
  })
})

describe('applicantFacingStatus', () => {
  it('holds a decision back until the cycle reaches the Decision round', () => {
    for (const stage of ['application', 'coffee_chat', 'group_showcase', 'final_round', null]) {
      assert.equal(applicantFacingStatus('rejected', stage), 'in_progress', `rejected at ${stage}`)
      assert.equal(applicantFacingStatus('accepted', stage), 'in_progress', `accepted at ${stage}`)
    }
    assert.equal(applicantFacingStatus('rejected', 'decision'), 'rejected')
    assert.equal(applicantFacingStatus('accepted', 'decision'), 'accepted')
  })

  it('always shows in progress and the applicant\'s own withdrawal', () => {
    assert.equal(applicantFacingStatus('in_progress', 'application'), 'in_progress')
    assert.equal(applicantFacingStatus('withdrawn', 'application'), 'withdrawn')
  })
})

describe('the Google Form webhook auto-rejects only a first submission', () => {
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  /** `prior`: whether the cycle already holds an application for this UID. */
  function webhookStub(prior: boolean) {
    const rpcs: Rpc[] = []
    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.url
      const method = (init?.method || 'GET').toUpperCase()
      const rpc = url.match(/\/rest\/v1\/rpc\/([a-z_]+)/)
      if (rpc) {
        const body = JSON.parse(init!.body as string)
        rpcs.push({ name: rpc[1], body })
        return json(body.p_app_ids.length)
      }
      if (url.includes('/rest/v1/cycles')) {
        return json({ id: 'cycle-1', name: 'Fall 2025', webhook_secret: 'right-secret', season: 'fall', year: 2025 })
      }
      if (url.includes('/rest/v1/users')) return json({ code: 'PGRST116', message: 'no rows' }, 406)
      if (url.includes('/rest/v1/applications')) {
        if (method === 'POST') return json({ id: 'app-1' }) // the upsert
        const u = new URL(url)
        if (u.searchParams.get('select') === 'id') return prior ? json({ id: 'app-1' }) : json(null) // the prior lookup
        return json([{ id: 'app-1', cohort: 'senior', stage: 'application', status: 'in_progress' }]) // the cohort read
      }
      return json([])
    }) as typeof fetch
    return rpcs
  }

  const payload = {
    Email: 'applicant@ucla.edu',
    'UCLA ID': '123456789',
    'First name': 'Jo',
    'Last name': 'Bruin',
    'Graduation year': '2026',
    GPA: '3.85',
    Major: 'Economics',
  }
  const post = () =>
    app.request(
      '/api/webhooks/google-form',
      { method: 'POST', headers: { 'content-type': 'application/json', 'x-webhook-secret': 'right-secret' }, body: JSON.stringify(payload) },
      { ...ENV, DOC_SYNC: { sendBatch: async () => {} } } as unknown as Bindings,
    )

  it('rejects a senior on their first submission', async () => {
    const rpcs = webhookStub(false)
    assert.equal((await post()).status, 200)
    assert.equal(rpcs.length, 1)
    assert.equal(rpcs[0].body.p_note, `${AUTO_REJECT_NOTE_PREFIX} senior cohort`)
  })

  it('never rejects on a resubmission, which the room may have reset', async () => {
    const rpcs = webhookStub(true)
    assert.equal((await post()).status, 200)
    assert.equal(rpcs.length, 0)
  })
})
