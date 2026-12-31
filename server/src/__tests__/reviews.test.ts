import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clearActorCache } from '../authz/actor'
import { coalesceNoteFields } from '../data/reviews'
import { NOTE_MAX_LENGTH } from '../types'
import { NOTE_MAX_LENGTH as CLIENT_NOTE_MAX_LENGTH } from '../../../client/src/types/index'
import { SERVICE_KEY, answerUsers, call, eqFilter, pgrst, pgrstError, user } from './support/worker'

const ADMIN = user('admin')
const MEMBER = user('member')
const INACTIVE_MEMBER = user('member', false)
const APPLICANT = user('applicant')
const USERS = [ADMIN, MEMBER, INACTIVE_MEMBER, APPLICANT]

const APP_ID = crypto.randomUUID()

interface Captured {
  upserts: { url: string; body: any; headers: Headers }[]
  requestHeaders: Headers[]
}
let captured: Captured
let phase: string
let applicantId: string
let upsertError: { code: string; message: string } | null
/** The review already saved, for the checks on which version a save started from. */
let stored: Record<string, any> | null

const realFetch = globalThis.fetch

function installStub() {
  captured = { upserts: [], requestHeaders: [] }

  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method || 'GET').toUpperCase()
    const headers = new Headers(init?.headers)
    captured.requestHeaders.push(headers)

    if (url.includes('/rest/v1/users')) return answerUsers(url, init, USERS)

    if (url.includes('/rest/v1/applications')) {
      if (eqFilter(url, 'id') !== APP_ID) return pgrst(init, null)
      return pgrst(init, {
        id: APP_ID,
        applicant_id: applicantId,
        cycle_id: 'cycle-1',
        cycle: { current_stage: 'coffee_chat', current_phase: phase, applications_close_at: null },
      })
    }

    if (url.includes('/rest/v1/reviews') && method === 'GET') return pgrst(init, stored ?? [])
    if (url.includes('/rest/v1/reviews') && method === 'PATCH') {
      if (!stored || eqFilter(url, 'updated_at') !== stored.updated_at) return pgrst(init, [])
      stored = { ...stored, ...JSON.parse(init!.body as string) }
      return pgrst(init, stored)
    }
    if (url.includes('/rest/v1/reviews') && method === 'POST' && !url.includes('on_conflict')) {
      if (stored) return pgrstError(409, { code: '23505', message: 'duplicate key' })
      stored = { id: 'review-1', submitted_at: null, ...JSON.parse(init!.body as string) }
      return pgrst(init, stored)
    }

    if (url.includes('/rest/v1/reviews') && method === 'POST') {
      const body = JSON.parse(init!.body as string)
      captured.upserts.push({ url, body, headers })
      if (upsertError) return pgrstError(400, upsertError)
      return pgrst(init, { id: 'review-1', submitted_at: null, ...body })
    }

    return pgrst(init, null)
  }) as typeof fetch
}

const put = (userId: string | null, body: Record<string, unknown>) =>
  call('PUT', '/api/reviews', userId, body)

const DRAFT = {
  application_id: APP_ID,
  stage: 'coffee_chat',
  scores: { overall: 4 },
  note_fields: { overall: '  strong structure  ' },
}

describe('PUT /api/reviews', () => {
  beforeEach(() => {
    clearActorCache()
    phase = 'grading'
    applicantId = APPLICANT.id
    upsertError = null
    stored = null
    installStub()
  })

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('401 without a token', async () => {
    const res = await put(null, DRAFT)
    assert.equal(res.status, 401)
    assert.equal(captured.upserts.length, 0)
  })

  it('403 for an applicant, with the same detail the old middleware gave', async () => {
    const res = await put(APPLICANT.id, DRAFT)
    assert.equal(res.status, 403)
    assert.deepEqual(await res.json(), { detail: 'staff only' })
    assert.equal(captured.upserts.length, 0)
  })

  it('403 for a deactivated member', async () => {
    const res = await put(INACTIVE_MEMBER.id, DRAFT)
    assert.equal(res.status, 403)
    assert.equal(captured.upserts.length, 0)
  })

  it('404 for an application that does not exist', async () => {
    const res = await put(MEMBER.id, { ...DRAFT, application_id: crypto.randomUUID() })
    assert.equal(res.status, 404)
    assert.equal(captured.upserts.length, 0)
  })

  it('409 for a member outside grading and deliberation — nothing is written', async () => {
    for (const p of ['setup', 'closed']) {
      phase = p
      const res = await put(MEMBER.id, DRAFT)
      assert.equal(res.status, 409, p)
    }
    assert.equal(captured.upserts.length, 0)
  })

  it('a member may save during grading and during deliberation', async () => {
    for (const p of ['grading', 'deliberation']) {
      phase = p
      const res = await put(MEMBER.id, DRAFT)
      assert.equal(res.status, 200, p)
    }
    assert.equal(captured.upserts.length, 2)
  })

  it('a member can’t change another round’s review, whatever the phase; an admin can', async () => {
    for (const stage of ['application', 'group_showcase', 'final_round']) {
      const res = await put(MEMBER.id, { ...DRAFT, stage })
      assert.equal(res.status, 409, stage)
      assert.match(((await res.json()) as { detail: string }).detail, /that round isn't running/)
    }
    assert.equal(captured.upserts.length, 0)
    assert.equal((await put(ADMIN.id, { ...DRAFT, stage: 'group_showcase' })).status, 200)
  })

  it('nobody reviews their own application, admins included', async () => {
    for (const who of [MEMBER, ADMIN]) {
      applicantId = who.id
      assert.equal((await put(who.id, DRAFT)).status, 403)
    }
    assert.equal(captured.upserts.length, 0)
  })

  it('an admin may correct a review in any phase', async () => {
    phase = 'closed'
    const res = await put(ADMIN.id, DRAFT)
    assert.equal(res.status, 200)
    assert.equal(captured.upserts[0].body.reviewer_id, ADMIN.id)
  })

  it('writes the actor as reviewer, whatever the body claims', async () => {
    const res = await put(MEMBER.id, { ...DRAFT, reviewer_id: ADMIN.id, reviewerId: ADMIN.id })
    assert.equal(res.status, 200)
    const { body } = captured.upserts[0]
    assert.equal(body.reviewer_id, MEMBER.id)
    assert.deepEqual(
      Object.keys(body).sort(),
      ['application_id', 'note_fields', 'reviewer_id', 'scores', 'stage', 'updated_at'],
    )
  })

  it('a draft never sends submitted_at, so saving cannot un-submit', async () => {
    await put(MEMBER.id, DRAFT)
    assert.equal('submitted_at' in captured.upserts[0].body, false)
  })

  it('submitting stamps submitted_at', async () => {
    await put(MEMBER.id, { ...DRAFT, submit: true })
    assert.equal(typeof captured.upserts[0].body.submitted_at, 'string')
  })

  it('trims notes and upserts on the review key', async () => {
    await put(MEMBER.id, DRAFT)
    const { body, url } = captured.upserts[0]
    assert.deepEqual(body.note_fields, { overall: 'strong structure' })
    assert.match(url, /on_conflict=application_id%2Creviewer_id%2Cstage/)
  })

  it('every database call uses the service key, never the member\'s token', async () => {
    await put(MEMBER.id, DRAFT)
    for (const h of captured.requestHeaders) {
      assert.equal(h.get('apikey'), SERVICE_KEY)
      assert.equal(h.get('Authorization'), `Bearer ${SERVICE_KEY}`)
    }
  })

  it('returns the saved review in the same shape as before', async () => {
    const res = await put(MEMBER.id, DRAFT)
    const { updated_at, ...review } = (await res.json()) as Record<string, unknown>
    assert.equal(typeof updated_at, 'string')
    assert.deepEqual(review, {
      id: 'review-1',
      application_id: APP_ID,
      reviewer_id: MEMBER.id,
      stage: 'coffee_chat',
      scores: { overall: 4 },
      note_fields: { overall: 'strong structure' },
      submitted_at: null,
    })
  })

  it('a second device can’t wipe what the first one wrote', async () => {
    const save = (note: string, seen_updated_at: string | null) =>
      put(MEMBER.id, { ...DRAFT, note_fields: { notes: note }, seen_updated_at })
    const first = (await (await save('from the laptop', null)).json()) as { updated_at: string }
    assert.equal(stored!.note_fields.notes, 'from the laptop')

    // The phone opened the review before that, when there was none.
    const res = await save('', null)
    assert.equal(res.status, 409)
    assert.equal(((await res.json()) as { code: string }).code, 'stale')
    assert.equal(stored!.note_fields.notes, 'from the laptop')

    await new Promise((r) => setTimeout(r, 2))
    assert.equal((await save('more from the laptop', first.updated_at)).status, 200)
    assert.equal((await save('older', first.updated_at)).status, 409)
    assert.equal(stored!.note_fields.notes, 'more from the laptop')
  })

  it('sending the same save again, because the answer got lost, is not a clash', async () => {
    const same = { ...DRAFT, note_fields: { b: '2', a: '1' }, seen_updated_at: null }
    assert.equal((await put(MEMBER.id, same)).status, 200)
    stored!.note_fields = { a: '1', b: '2' }
    assert.equal((await put(MEMBER.id, same)).status, 200)
    // A submit that never landed is still to do.
    assert.equal((await put(MEMBER.id, { ...same, submit: true })).status, 409)
  })

  it('refuses a note longer than NOTE_MAX_LENGTH — nothing is written', async () => {
    const res = await put(MEMBER.id, {
      ...DRAFT,
      note_fields: { notes: 'x'.repeat(NOTE_MAX_LENGTH + 1) },
    })
    assert.equal(res.status, 422, 'request validation answers 422')
    assert.equal(captured.upserts.length, 0)

    const ok = await put(MEMBER.id, {
      ...DRAFT,
      note_fields: { notes: 'x'.repeat(NOTE_MAX_LENGTH) },
    })
    assert.equal(ok.status, 200)
  })

  it('agrees with the client on where the limit is', () => {
    // Two constants in two packages, each commented as mirroring the other.
    // Raise one without the other and the notes box lets a grader type what
    // this endpoint then refuses.
    assert.equal(NOTE_MAX_LENGTH, CLIENT_NOTE_MAX_LENGTH)
  })

  it('folds a stale tab\'s old coffee chat fields into notes', async () => {
    await put(MEMBER.id, {
      ...DRAFT,
      note_fields: { notes: 'Earlier notes', cc_topics: ' Consulting ', cc_impressions: '', cc_flags: 'Late' },
    })
    assert.deepEqual(captured.upserts[0].body.note_fields, {
      notes: 'Earlier notes\n\nWhat you talked about\nConsulting\n\nConcerns / follow-ups\nLate',
    })
  })

  it('a database rejection comes back as 422 with its message', async () => {
    upsertError = { code: 'P0001', message: 'review scores must be integers 1-5 or null, got 7' }
    const res = await put(MEMBER.id, DRAFT)
    assert.equal(res.status, 422)
    assert.deepEqual(await res.json(), { detail: upsertError.message })
  })
})

describe('coalesceNoteFields', () => {
  it('leaves a review with no old fields untouched', () => {
    const fields = { notes: 'Hello' }
    assert.equal(coalesceNoteFields('coffee_chat', fields), fields)
  })

  it('orders old fields as they were shown, each under its heading', () => {
    assert.deepEqual(
      coalesceNoteFields('group_showcase', { gi_flags: 'C', gi_contribution: 'A', gi_impressions: 'B' }),
      { notes: 'What they did in the group\nA\n\nImpressions\nB\n\nConcerns / follow-ups\nC' },
    )
  })

  it('folds final round case and behavioral notes after existing notes', () => {
    assert.deepEqual(
      coalesceNoteFields('final_round', { notes: 'Main', case_notes: 'Case', behavioral: '' }),
      { notes: 'Main\n\nCase notes\nCase' },
    )
  })

  it('drops old keys that were empty and leaves other rounds alone', () => {
    assert.deepEqual(coalesceNoteFields('coffee_chat', { cc_topics: '' }), { notes: '' })
    const decision = { cc_topics: 'kept' }
    assert.equal(coalesceNoteFields('decision', decision), decision)
  })
})
