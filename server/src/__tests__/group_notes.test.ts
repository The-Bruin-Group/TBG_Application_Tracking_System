import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { NOTE_MAX_LENGTH } from '../types'
import { answerUsers, call, eqFilter, pgrst, user } from './support/worker'

const ADMIN = user('admin')
const MEMBER = user('member')
const INACTIVE = user('member', false)
const APPLICANT = user('applicant')
const GROUP_ID = crypto.randomUUID()
const APP_ID = crypto.randomUUID()

let stage: string
let phase: string
let seated: boolean
let notes: { author_id: string; notes: string }[]
let writes: { method: string; url: string; body: any }[]
let cycleStage: string
const realFetch = globalThis.fetch

const PATH = `/api/groups/${GROUP_ID}/note`
const READ = `/api/groups/notes?application_id=${APP_ID}`
const save = (who: { id: string }, text = 'Never agreed') => call('PUT', PATH, who.id, { notes: text })

describe('group notes', () => {
  beforeEach(() => {
    clearActorCache()
    stage = 'group_showcase'
    phase = 'grading'
    cycleStage = 'group_showcase'
    seated = true
    notes = [{ author_id: ADMIN.id, notes: 'admin note' }, { author_id: MEMBER.id, notes: 'member note' }]
    writes = []
    globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.url
      if (url.includes('/rest/v1/users')) return answerUsers(url, init, [ADMIN, MEMBER, INACTIVE, APPLICANT])
      if (url.includes('/rest/v1/pnm_group_notes')) {
        const method = init?.method ?? 'GET'
        if (method !== 'GET') {
          writes.push({ method, url, body: init?.body ? JSON.parse(init.body as string) : null })
          return pgrst(init, null)
        }
        const author = eqFilter(url, 'author_id')
        return pgrst(init, notes.filter((n) => !author || n.author_id === author))
      }
      if (url.includes('/rest/v1/pnm_group_members')) {
        return pgrst(init, seated ? [{ group_id: GROUP_ID, pnm_groups: { label: 'Group Showcase Group 2' } }] : [])
      }
      if (url.includes('/rest/v1/pnm_groups')) return pgrst(init, [{ stage, cycles: { current_stage: cycleStage, current_phase: phase } }])
      return pgrst(init, null)
    }) as typeof fetch
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('is staff only, to read and to write', async () => {
    for (const who of [INACTIVE, APPLICANT]) {
      assert.equal((await save(who)).status, 403)
      assert.equal((await call('GET', PATH, who.id)).status, 403)
      assert.equal((await call('GET', READ, who.id)).status, 403)
    }
    assert.equal(writes.length, 0)
  })

  it("always writes the caller's own note, whatever author the body names", async () => {
    const res = await call('PUT', PATH, MEMBER.id, { notes: ' Never agreed ', author_id: ADMIN.id })
    assert.equal(res.status, 204)
    assert.deepEqual(writes.map((w) => w.body), [{ group_id: GROUP_ID, author_id: MEMBER.id, notes: 'Never agreed' }])
  })

  it("a blank note deletes the caller's own and nobody else's", async () => {
    assert.equal((await save(MEMBER, '  ')).status, 204)
    assert.equal(writes[0].method, 'DELETE')
    assert.equal(eqFilter(writes[0].url, 'group_id'), GROUP_ID)
    assert.equal(eqFilter(writes[0].url, 'author_id'), MEMBER.id)
  })

  it('members write during grading and deliberation, admins in any phase', async () => {
    for (const [p, member] of [['setup', 409], ['grading', 204], ['deliberation', 204], ['closed', 409]] as const) {
      phase = p
      assert.equal((await save(MEMBER)).status, member, p)
      assert.equal((await save(ADMIN)).status, 204, p)
    }
  })

  it('members can’t change notes once the round is over; admins can', async () => {
    cycleStage = 'decision'
    assert.equal((await save(MEMBER)).status, 409)
    assert.equal((await save(ADMIN)).status, 204)
  })

  it('is for Group Showcase only, and no longer than any other note', async () => {
    assert.equal((await save(ADMIN, 'x'.repeat(NOTE_MAX_LENGTH + 1))).status, 422)
    stage = 'coffee_chat'
    assert.equal((await save(ADMIN)).status, 422)
    assert.equal(writes.length, 0)
  })

  it("an admin reads every note, a member only their own, and neither gets an author's id", async () => {
    assert.deepEqual(await (await call('GET', READ, ADMIN.id)).json(), {
      group_label: 'Group Showcase Group 2',
      notes: [{ text: 'admin note', mine: true }, { text: 'member note', mine: false }],
    })
    assert.deepEqual(await (await call('GET', READ, MEMBER.id)).json(), {
      group_label: 'Group Showcase Group 2',
      notes: [{ text: 'member note', mine: true }],
    })
    assert.deepEqual(await (await call('GET', PATH, MEMBER.id)).json(), { notes: 'member note' })
  })

  it('is empty for someone with no showcase group, and for a grader with no note', async () => {
    seated = false
    notes = []
    assert.deepEqual(await (await call('GET', READ, ADMIN.id)).json(), { group_label: null, notes: [] })
    assert.deepEqual(await (await call('GET', PATH, ADMIN.id)).json(), { notes: '' })
  })
})
