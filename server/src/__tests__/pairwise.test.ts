import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { SERVICE_KEY, answerUsers, call, pgrst, user } from './support/worker'
import { REVIEWER_COMPARISON_CAP } from '../types'
import { REVIEWER_COMPARISON_CAP as CLIENT_CAP } from '../../../client/src/lib/pairwiseMatching'

const ADMIN = user('admin')
const MEMBER = user('member')
const OTHER_MEMBER = user('member')
const INACTIVE_MEMBER = user('member', false)
const APPLICANT = user('applicant')
const USERS = [ADMIN, MEMBER, OTHER_MEMBER, INACTIVE_MEMBER, APPLICANT]

const CYCLE_ID = crypto.randomUUID()
const [A, B, C, D] = Array.from({ length: 4 }, () => crypto.randomUUID()).sort()

interface Comp {
  id: string
  cycle_id: string
  reviewer_id: string
  application_a_id: string
  application_b_id: string
  submitted_at: string | null
}
let comps: Comp[]
let phase: string
let cycleStage: string
/** Applications staff sent in themselves. */
let ownApps: { id: string; applicant_id: string }[]

interface Captured {
  updates: { url: string; body: any; matched: string[] }[]
  deletes: string[][]
  upserts: { body: any; prefer: string | null; url: string }[]
  rpcs: any[]
  headers: Headers[]
}
let captured: Captured

const realFetch = globalThis.fetch

/** Apply the PostgREST filters this route uses to the in-memory table. */
function matching(url: string): Comp[] {
  const q = new URL(url).searchParams
  return comps.filter((c) => {
    for (const [col, raw] of q.entries()) {
      if (['select', 'offset', 'limit', 'on_conflict', 'columns'].includes(col)) continue
      const v = (c as any)[col]
      if (raw.startsWith('eq.') && v !== raw.slice(3)) return false
      if (raw === 'is.null' && v !== null) return false
      if (raw.startsWith('in.(') && !raw.slice(4, -1).split(',').map((s) => s.replace(/"/g, '')).includes(v)) return false
    }
    return true
  })
}

function installStub() {
  captured = { updates: [], deletes: [], upserts: [], rpcs: [], headers: [] }

  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method || 'GET').toUpperCase()
    const headers = new Headers(init?.headers)
    captured.headers.push(headers)
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

    if (url.includes('/rest/v1/users')) return answerUsers(url, init, USERS)

    if (url.includes('/rest/v1/rpc/prune_pairwise_comparisons')) {
      captured.rpcs.push({ fn: 'prune', ...JSON.parse(init!.body as string) })
      return json(7)
    }
    if (url.includes('/rest/v1/rpc/reassign_pairwise_reviewer')) {
      captured.rpcs.push({ fn: 'reassign', ...JSON.parse(init!.body as string) })
      return json({ moved: 3, total_open: 4 })
    }

    if (url.includes('/rest/v1/rpc/rebalance_pairwise_comparisons')) {
      const body = JSON.parse(init!.body as string)
      captured.rpcs.push(body)
      return json(body.p_moves.length - 1) // one move collides and is skipped
    }

    if (url.includes('/rest/v1/applications')) {
      const who = new URL(url).searchParams.get('applicant_id')!
      return json(ownApps.filter((a) => who.includes(a.applicant_id)))
    }

    if (url.includes('/rest/v1/pairwise_comparisons')) {
      const q = new URL(url).searchParams
      if (method === 'GET') {
        const rows = matching(url)
        if (q.get('select')?.includes('cycle:cycles')) {
          const row = rows[0]
          return pgrst(init, row ? { ...row, cycle: { current_stage: cycleStage, current_phase: phase } } : null)
        }
        const offset = Number(q.get('offset') ?? 0)
        const limit = Number(q.get('limit') ?? rows.length)
        return json(rows.slice(offset, offset + limit))
      }
      if (method === 'PATCH') {
        const body = JSON.parse(init!.body as string)
        const matched = matching(url)
        for (const row of matched) Object.assign(row, body)
        captured.updates.push({ url, body, matched: matched.map((r) => r.id) })
        return json(matched.map((r) => ({ id: r.id })))
      }
      if (method === 'DELETE') {
        const doomed = matching(url).map((r) => r.id)
        captured.deletes.push(doomed)
        comps = comps.filter((r) => !doomed.includes(r.id))
        return new Response(null, { status: 204 })
      }
      if (method === 'POST') {
        captured.upserts.push({ body: JSON.parse(init!.body as string), prefer: headers.get('Prefer'), url })
        return new Response(null, { status: 201 })
      }
    }
    return pgrst(init, null)
  }) as typeof fetch
}

const comp = (reviewer: string, a: string, b: string, submitted = false): Comp => ({
  id: crypto.randomUUID(),
  cycle_id: CYCLE_ID,
  reviewer_id: reviewer,
  application_a_id: a,
  application_b_id: b,
  submitted_at: submitted ? '2026-09-01T00:00:00Z' : null,
})

describe('pairwise', () => {
  beforeEach(() => {
    clearActorCache()
    phase = 'grading'
    cycleStage = 'application'
    ownApps = []
    comps = []
    installStub()
  })

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('401 without a token; admin endpoints give a member 403 and touch nothing', async () => {
    assert.equal((await call('POST', '/api/pairwise/prune', null, { cycle_id: CYCLE_ID })).status, 401)
    const bodies: [string, unknown][] = [
      ['assignments', { assignments: [] }],
      ['rebalance', { reassignments: [] }],
      ['prune', { cycle_id: CYCLE_ID }],
      ['reassign-reviewer', { cycle_id: CYCLE_ID, from_reviewer_id: OTHER_MEMBER.id, target_reviewer_ids: [MEMBER.id] }],
    ]
    for (const [path, body] of bodies) {
      const res = await call('POST', `/api/pairwise/${path}`, MEMBER.id, body)
      assert.equal(res.status, 403, path)
      assert.deepEqual(await res.json(), { detail: 'admin only' })
    }
    assert.equal(captured.updates.length + captured.deletes.length + captured.upserts.length + captured.rpcs.length, 0)
  })

  describe('POST /api/pairwise/comparisons/:id/submit', () => {
    const submit = (who: string, id: string, winner: string) =>
      call('POST', `/api/pairwise/comparisons/${id}/submit`, who, { winner_application_id: winner, reason_tags: ['resume'], notes: 'n' })

    it('a member submits their own comparison during grading — only the four submit columns, scoped to them', async () => {
      const mine = comp(MEMBER.id, A, B)
      comps = [mine]
      const res = await submit(MEMBER.id, mine.id, B)
      assert.equal(res.status, 200)
      const { body, url } = captured.updates[0]
      assert.deepEqual(Object.keys(body).sort(), ['notes', 'reason_tags', 'submitted_at', 'winner_application_id'])
      assert.equal(new URL(url).searchParams.get('reviewer_id'), `eq.${MEMBER.id}`)
      const json = (await res.json()) as any
      assert.equal(json.id, mine.id)
      assert.equal(json.winner_application_id, B)
    })

    it('someone else\'s comparison is a 404 for a member, as when RLS hid it — never a 403', async () => {
      const theirs = comp(OTHER_MEMBER.id, A, B)
      comps = [theirs]
      const res = await submit(MEMBER.id, theirs.id, A)
      assert.equal(res.status, 404)
      assert.equal(captured.updates.length, 0)
    })

    it('outside grading a member gets 409 and nothing is written', async () => {
      const mine = comp(MEMBER.id, A, B)
      comps = [mine]
      for (const p of ['setup', 'deliberation', 'closed']) {
        phase = p
        assert.equal((await submit(MEMBER.id, mine.id, A)).status, 409, p)
      }
      assert.equal(captured.updates.length, 0)
    })

    it('is closed to members once the resume round is over, though later rounds grade too', async () => {
      const mine = comp(MEMBER.id, A, B)
      comps = [mine]
      cycleStage = 'coffee_chat'
      assert.equal((await submit(MEMBER.id, mine.id, A)).status, 409)
      assert.equal(captured.updates.length, 0)
      assert.equal((await submit(ADMIN.id, mine.id, A)).status, 200)
    })

    it('nobody judges a comparison they are in, admins included', async () => {
      for (const who of [MEMBER, ADMIN]) {
        ownApps = [{ id: B, applicant_id: who.id }]
        const mine = comp(who.id, A, B)
        comps = [mine]
        assert.equal((await submit(who.id, mine.id, B)).status, 403)
      }
      assert.equal(captured.updates.length, 0)
    })

    it('an admin may submit anyone\'s comparison in any phase, unscoped', async () => {
      phase = 'closed'
      const theirs = comp(OTHER_MEMBER.id, A, B)
      comps = [theirs]
      assert.equal((await submit(ADMIN.id, theirs.id, A)).status, 200)
      assert.equal(new URL(captured.updates[0].url).searchParams.get('reviewer_id'), null)
    })

    it('the winner must be one of the pair', async () => {
      const mine = comp(MEMBER.id, A, B)
      comps = [mine]
      assert.equal((await submit(MEMBER.id, mine.id, C)).status, 422)
      assert.equal(captured.updates.length, 0)
    })

    it('a comparison reassigned mid-submit matches nothing and is a 404, not a silent success', async () => {
      const mine = comp(MEMBER.id, A, B)
      comps = [mine]
      // Reassign between the lookup and the write: the stub applies the write's
      // reviewer filter against the current row.
      const realStubFetch = globalThis.fetch
      globalThis.fetch = (async (input: any, init?: RequestInit) => {
        if ((init?.method || 'GET').toUpperCase() === 'PATCH') mine.reviewer_id = OTHER_MEMBER.id
        return realStubFetch(input, init)
      }) as typeof fetch
      assert.equal((await submit(MEMBER.id, mine.id, A)).status, 404)
    })

    it('applicants, deactivated members and malformed ids are refused', async () => {
      const mine = comp(MEMBER.id, A, B)
      comps = [mine]
      assert.equal((await submit(APPLICANT.id, mine.id, A)).status, 403)
      assert.equal((await submit(INACTIVE_MEMBER.id, mine.id, A)).status, 403)
      assert.equal((await submit(MEMBER.id, 'not-an-id', A)).status, 404)
      assert.equal(captured.updates.length, 0)
    })
  })

  describe('admin tools', () => {
    it('assignments store each pair smallest-id first and skip pairs already held', async () => {
      const res = await call('POST', '/api/pairwise/assignments', ADMIN.id, {
        assignments: [{ cycle_id: CYCLE_ID, reviewer_id: MEMBER.id, pool: 'freshman', application_a_id: B, application_b_id: A }],
      })
      assert.deepEqual(await res.json(), { success: true, inserted: 1 })
      const { body, prefer, url } = captured.upserts[0]
      assert.equal(body[0].application_a_id, A)
      assert.equal(body[0].application_b_id, B)
      assert.match(prefer ?? '', /resolution=ignore-duplicates/)
      assert.match(url, /on_conflict=reviewer_id%2Capplication_a_id%2Capplication_b_id/)
    })

    it('assignments leave a reviewer out of comparisons they are in', async () => {
      ownApps = [{ id: A, applicant_id: MEMBER.id }]
      const pair = (reviewer_id: string, a: string, b: string) => ({ cycle_id: CYCLE_ID, reviewer_id, pool: 'freshman', application_a_id: a, application_b_id: b })
      const res = await call('POST', '/api/pairwise/assignments', ADMIN.id, {
        assignments: [pair(MEMBER.id, A, B), pair(MEMBER.id, C, D), pair(OTHER_MEMBER.id, A, B)],
      })
      assert.deepEqual(await res.json(), { success: true, inserted: 2 })
      assert.deepEqual(captured.upserts[0].body.map((r: any) => [r.reviewer_id, r.application_a_id]), [[MEMBER.id, C], [OTHER_MEMBER.id, A]])
    })

    describe('the per-reviewer cap (#164)', () => {
      /** `n` comparisons for a reviewer, each a distinct made-up pair. */
      const load = (reviewer: string, n: number, submitted = false) =>
        Array.from({ length: n }, () => {
          const [a, b] = [crypto.randomUUID(), crypto.randomUUID()].sort()
          return comp(reviewer, a, b, submitted)
        })
      const assign = (reviewer: string, a: string, b: string) => ({
        cycle_id: CYCLE_ID, reviewer_id: reviewer, pool: 'freshman', application_a_id: a, application_b_id: b,
      })

      it('matches the cap the client plans to', () => {
        assert.equal(REVIEWER_COMPARISON_CAP, 80)
        assert.equal(CLIENT_CAP, REVIEWER_COMPARISON_CAP)
      })

      it('refuses a batch that takes a reviewer past the cap, and writes nothing', async () => {
        // Judged comparisons count too: the cap is on the whole cycle's work.
        comps = [...load(MEMBER.id, 40, true), ...load(MEMBER.id, 40)]
        const res = await call('POST', '/api/pairwise/assignments', ADMIN.id, {
          assignments: [assign(MEMBER.id, A, B)],
        })
        assert.equal(res.status, 409)
        assert.match(((await res.json()) as { detail?: string }).detail ?? '', /1 reviewer would pass 80/)
        assert.equal(captured.upserts.length, 0)
      })

      it('lets a reviewer fill up to exactly the cap', async () => {
        comps = load(MEMBER.id, 79)
        const res = await call('POST', '/api/pairwise/assignments', ADMIN.id, {
          assignments: [assign(MEMBER.id, A, B), assign(OTHER_MEMBER.id, A, B)],
        })
        assert.equal(res.status, 200)
        assert.equal(captured.upserts.length, 1)
      })

      it('does not count a pair the reviewer already holds, which the insert skips', async () => {
        comps = [...load(MEMBER.id, 79), comp(MEMBER.id, A, B)] // 80, including A–B
        const res = await call('POST', '/api/pairwise/assignments', ADMIN.id, {
          assignments: [assign(MEMBER.id, B, A)],
        })
        assert.equal(res.status, 200)
      })
    })

    it('rebalance passes the plan to the database function and reports skipped moves', async () => {
      const moves = [{ id: crypto.randomUUID(), reviewer_id: MEMBER.id }, { id: crypto.randomUUID(), reviewer_id: OTHER_MEMBER.id }]
      const res = await call('POST', '/api/pairwise/rebalance', ADMIN.id, { reassignments: moves })
      assert.deepEqual(await res.json(), { success: true, moved: 1, skipped: 1 })
      assert.deepEqual(captured.rpcs[0], { p_moves: moves })
    })

    it('prune is one call to prune_pairwise_comparisons — no paging through the Worker', async () => {
      const res = await call('POST', '/api/pairwise/prune', ADMIN.id, { cycle_id: CYCLE_ID, target_coverage: 2 })
      assert.deepEqual(await res.json(), { success: true, pruned: 7 })
      assert.deepEqual(captured.rpcs, [{ fn: 'prune', p_cycle: CYCLE_ID, p_target: 2 }])
      assert.equal(captured.deletes.length, 0)
    })

    it('reassign is one call to reassign_pairwise_reviewer, answering in the old shape', async () => {
      const res = await call('POST', '/api/pairwise/reassign-reviewer', ADMIN.id, {
        cycle_id: CYCLE_ID,
        from_reviewer_id: OTHER_MEMBER.id,
        target_reviewer_ids: [ADMIN.id, MEMBER.id],
      })
      assert.deepEqual(await res.json(), { success: true, moved: 3, totalOpen: 4 })
      assert.deepEqual(captured.rpcs, [{
        fn: 'reassign', p_cycle: CYCLE_ID, p_from: OTHER_MEMBER.id, p_targets: [ADMIN.id, MEMBER.id],
      }])
      assert.equal(captured.updates.length, 0)
    })

    it('every database call uses the service key', async () => {
      await call('POST', '/api/pairwise/prune', ADMIN.id, { cycle_id: CYCLE_ID, target_coverage: 1 })
      for (const h of captured.headers) assert.equal(h.get('apikey'), SERVICE_KEY)
    })
  })
})
