import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import type { Actor } from '../authz/actor'
import { loadActor, forgetActor, clearActorCache } from '../authz/actor'
import { HttpError } from '../authz/errors'
import { requirePhase } from '../authz/phase'
import {
  isAdmin,
  isStaff,
  requireSignedIn,
  requireStaff,
  requireAdmin,
  ownsApplication,
  applicantCanEdit,
  canEditApplication,
  namesVisible,
  documentVisibleTo,
  demographicsVisibleTo,
  storagePathBelongsTo,
  type CycleFacts,
} from '../authz/policies'
import { pick } from '../data/shape'
import type { DocumentKind } from '../types'

const ADMIN: Actor = { id: 'admin-1', role: 'admin', isActive: true }
const MEMBER: Actor = { id: 'member-1', role: 'member', isActive: true }
const APPLICANT: Actor = { id: 'applicant-1', role: 'applicant', isActive: true }
const OTHER_APPLICANT: Actor = { id: 'applicant-2', role: 'applicant', isActive: true }
const INACTIVE_ADMIN: Actor = { ...ADMIN, isActive: false }
const INACTIVE_MEMBER: Actor = { ...MEMBER, isActive: false }

const RESUME_ROUND: CycleFacts = { current_stage: 'application', applications_close_at: null }
const COFFEE_CHAT: CycleFacts = { current_stage: 'coffee_chat', applications_close_at: null }
const LATER_ROUNDS: CycleFacts[] = [
  COFFEE_CHAT,
  { current_stage: 'group_showcase', applications_close_at: null },
  { current_stage: 'final_round', applications_close_at: null },
  { current_stage: 'decision', applications_close_at: null },
]

const APPLICANTS_APP = { applicant_id: APPLICANT.id }
const UNLINKED_APP = { applicant_id: null }

function throwsStatus(fn: () => unknown, status: number) {
  assert.throws(fn, (err: unknown) => err instanceof HttpError && err.status === status)
}

describe('roles', () => {
  it('admin and staff require an active account', () => {
    assert.equal(isAdmin(ADMIN), true)
    assert.equal(isAdmin(INACTIVE_ADMIN), false)
    assert.equal(isAdmin(MEMBER), false)
    assert.equal(isStaff(ADMIN), true)
    assert.equal(isStaff(MEMBER), true)
    assert.equal(isStaff(INACTIVE_MEMBER), false)
    assert.equal(isStaff(APPLICANT), false)
  })

  it('require* throw 401 without an actor and 403 for the wrong role', () => {
    throwsStatus(() => requireSignedIn(null), 401)
    throwsStatus(() => requireStaff(undefined), 401)
    throwsStatus(() => requireStaff(APPLICANT), 403)
    throwsStatus(() => requireStaff(INACTIVE_MEMBER), 403)
    throwsStatus(() => requireAdmin(MEMBER), 403)
    throwsStatus(() => requireAdmin(INACTIVE_ADMIN), 403)
    assert.equal(requireAdmin(ADMIN), ADMIN)
    assert.equal(requireStaff(MEMBER), MEMBER)
  })
})

describe('applicant ownership and the deadline', () => {
  const open: CycleFacts = { current_stage: 'application', applications_close_at: '2026-10-01T07:00:00Z' }
  const before = new Date('2026-09-30T12:00:00Z')
  const after = new Date('2026-10-02T12:00:00Z')

  it('owns only a linked application with their id', () => {
    assert.equal(ownsApplication(APPLICANT, APPLICANTS_APP), true)
    assert.equal(ownsApplication(OTHER_APPLICANT, APPLICANTS_APP), false)
    assert.equal(ownsApplication(APPLICANT, UNLINKED_APP), false)
  })

  it('an applicant edits their own application until the deadline', () => {
    assert.equal(applicantCanEdit(APPLICANT, APPLICANTS_APP, open, before), true)
    assert.equal(applicantCanEdit(APPLICANT, APPLICANTS_APP, open, after), false)
    assert.equal(applicantCanEdit(OTHER_APPLICANT, APPLICANTS_APP, open, before), false)
    assert.equal(applicantCanEdit(APPLICANT, APPLICANTS_APP, RESUME_ROUND, after), true) // no deadline set
  })

  it('an admin edits any application at any time; a member edits none', () => {
    assert.equal(canEditApplication(ADMIN, APPLICANTS_APP, open, after), true)
    assert.equal(canEditApplication(MEMBER, APPLICANTS_APP, open, before), false)
  })
})

describe('namesVisible', () => {
  it('admins always see names', () => {
    assert.equal(namesVisible(ADMIN, RESUME_ROUND), true)
  })

  it('members are blind during the resume round and see names from coffee chat on', () => {
    assert.equal(namesVisible(MEMBER, RESUME_ROUND), false)
    for (const cycle of LATER_ROUNDS) assert.equal(namesVisible(MEMBER, cycle), true, cycle.current_stage)
  })

  it('an inactive member and an applicant never do', () => {
    assert.equal(namesVisible(INACTIVE_MEMBER, COFFEE_CHAT), false)
    assert.equal(namesVisible(APPLICANT, COFFEE_CHAT), false)
  })
})

describe('documentVisibleTo', () => {
  const doc = (kind: DocumentKind) => ({ kind })
  const KINDS: DocumentKind[] = ['name_blocked_resume', 'resume', 'headshot']

  it('admins open every document in every round', () => {
    for (const kind of KINDS) {
      for (const cycle of [RESUME_ROUND, ...LATER_ROUNDS]) {
        assert.equal(documentVisibleTo(ADMIN, doc(kind), APPLICANTS_APP, cycle), true, `${kind}/${cycle.current_stage}`)
      }
    }
  })

  it('during the resume round a member opens the blocked resume and headshot, not the named resume', () => {
    assert.equal(documentVisibleTo(MEMBER, doc('name_blocked_resume'), APPLICANTS_APP, RESUME_ROUND), true)
    assert.equal(documentVisibleTo(MEMBER, doc('headshot'), APPLICANTS_APP, RESUME_ROUND), true)
    assert.equal(documentVisibleTo(MEMBER, doc('resume'), APPLICANTS_APP, RESUME_ROUND), false)
  })

  it('from coffee chat on a member opens all three', () => {
    for (const cycle of LATER_ROUNDS) {
      for (const kind of KINDS) {
        assert.equal(documentVisibleTo(MEMBER, doc(kind), APPLICANTS_APP, cycle), true, `${kind}/${cycle.current_stage}`)
      }
    }
  })

  it('an inactive member opens nothing', () => {
    for (const kind of KINDS) {
      assert.equal(documentVisibleTo(INACTIVE_MEMBER, doc(kind), APPLICANTS_APP, COFFEE_CHAT), false, kind)
    }
  })

  it('an applicant opens every kind of their own document, in any round, and nobody else\'s', () => {
    for (const kind of KINDS) {
      for (const cycle of [RESUME_ROUND, ...LATER_ROUNDS]) {
        assert.equal(documentVisibleTo(APPLICANT, doc(kind), APPLICANTS_APP, cycle), true, `own ${kind}/${cycle.current_stage}`)
        assert.equal(documentVisibleTo(OTHER_APPLICANT, doc(kind), APPLICANTS_APP, cycle), false, `other ${kind}/${cycle.current_stage}`)
      }
      assert.equal(documentVisibleTo(APPLICANT, doc(kind), UNLINKED_APP, COFFEE_CHAT), false, `unlinked ${kind}`)
    }
  })
})

describe('demographicsVisibleTo', () => {
  it('admins and the applicant who reported them; never members, never another applicant', () => {
    assert.equal(demographicsVisibleTo(ADMIN, APPLICANTS_APP), true)
    assert.equal(demographicsVisibleTo(APPLICANT, APPLICANTS_APP), true)
    assert.equal(demographicsVisibleTo(MEMBER, APPLICANTS_APP), false)
    assert.equal(demographicsVisibleTo(OTHER_APPLICANT, APPLICANTS_APP), false)
    assert.equal(demographicsVisibleTo(INACTIVE_ADMIN, APPLICANTS_APP), false)
    assert.equal(demographicsVisibleTo(APPLICANT, UNLINKED_APP), false)
  })
})

describe('storagePathBelongsTo', () => {
  const APP = { id: 'a1b2c3d4-0000-4000-8000-00000000000a', applicant_id: 'a1b2c3d4-0000-4000-8000-0000000000aa' }
  const UNLINKED = { id: APP.id, applicant_id: null }
  const STRANGER = 'a1b2c3d4-0000-4000-8000-0000000000ff'

  it('accepts the application\'s folder and the applicant\'s own folder', () => {
    assert.equal(storagePathBelongsTo(`${APP.id}/resume.pdf`, 'resume', APP), true)
    assert.equal(storagePathBelongsTo(`${APP.applicant_id}/resume.pdf`, 'resume', APP), true)
    assert.equal(storagePathBelongsTo(`${APP.id}/name_blocked_resume.pdf`, 'name_blocked_resume', APP), true)
    for (const ext of ['png', 'jpg', 'jpeg', 'webp']) {
      assert.equal(storagePathBelongsTo(`${APP.applicant_id}/headshot.${ext}`, 'headshot', APP), true, ext)
    }
  })

  it('refuses anyone else\'s folder', () => {
    assert.equal(storagePathBelongsTo(`${STRANGER}/resume.pdf`, 'resume', APP), false)
    // An imported application with no account yet has only its own folder.
    assert.equal(storagePathBelongsTo(`${APP.applicant_id}/resume.pdf`, 'resume', UNLINKED), false)
    assert.equal(storagePathBelongsTo(`${APP.id}/resume.pdf`, 'resume', UNLINKED), true)
  })

  it('refuses a file of another kind, so the blind resume cannot point at the named one', () => {
    assert.equal(storagePathBelongsTo(`${APP.id}/resume.pdf`, 'name_blocked_resume', APP), false)
    assert.equal(storagePathBelongsTo(`${APP.id}/headshot.jpg`, 'resume', APP), false)
  })

  it('refuses anything the bucket would not have accepted', () => {
    for (const path of [
      `${APP.id}/../${STRANGER}/resume.pdf`,
      `${APP.id}/sub/resume.pdf`,
      `${APP.id}/resume.pdf.png`,
      `${APP.id}/resume.exe`,
      `/${APP.id}/resume.pdf`,
      `${APP.id}/resume.pdf `,
      `x${APP.id}/resume.pdf`,
      '',
    ]) {
      assert.equal(storagePathBelongsTo(path, 'resume', APP), false, JSON.stringify(path))
    }
  })
})

describe('requirePhase', () => {
  it('passes in an allowed phase and answers 409 otherwise', () => {
    requirePhase({ current_phase: 'grading' }, ['grading', 'deliberation'], 'reviews')
    throwsStatus(() => requirePhase({ current_phase: 'setup' }, ['grading'], 'pairwise comparisons'), 409)
    throwsStatus(() => requirePhase({ current_phase: 'closed' }, ['deliberation'], 'votes'), 409)
  })
})

describe('pick', () => {
  it('keeps only listed keys that are present, never sending undefined as null', () => {
    const body = { winner_id: 'a', submitted_at: undefined, reviewer_id: 'attacker' } as Record<string, unknown>
    const out = pick(body, ['winner_id', 'submitted_at'])
    assert.deepEqual(out, { winner_id: 'a' })
    assert.equal('reviewer_id' in out, false)
    assert.equal('submitted_at' in out, false)
  })
})

describe('loadActor', () => {
  const realFetch = globalThis.fetch
  const ENV = { SUPABASE_URL: 'https://stub.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'service-role-key' }
  let calls: string[]
  let row: Record<string, unknown> | null

  beforeEach(() => {
    clearActorCache()
    calls = []
    row = { id: 'member-1', role: 'member', is_active: true }
    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.url
      calls.push(url)
      const headers = new Headers(init?.headers)
      // The lookup must use the service key, never a user's token.
      assert.equal(headers.get('apikey'), 'service-role-key')
      return new Response(JSON.stringify(row), {
        status: row ? 200 : 406,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
  })

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('reads role and is_active from the users table', async () => {
    const actor = await loadActor(ENV, 'member-1', 0)
    assert.deepEqual(actor, { id: 'member-1', role: 'member', isActive: true })
    assert.equal(calls.length, 1)
    assert.match(calls[0], /\/rest\/v1\/users\?select=id%2Crole%2Cis_active&id=eq\.member-1/)
  })

  it('serves repeats from the cache for 15 seconds, then re-reads', async () => {
    await loadActor(ENV, 'member-1', 0)
    await loadActor(ENV, 'member-1', 14_999)
    assert.equal(calls.length, 1)

    row = { id: 'member-1', role: 'member', is_active: false }
    const later = await loadActor(ENV, 'member-1', 15_000)
    assert.equal(calls.length, 2)
    assert.equal(later?.isActive, false)
  })

  it('forgetActor forces the next request to re-read', async () => {
    await loadActor(ENV, 'member-1', 0)
    forgetActor('member-1')
    await loadActor(ENV, 'member-1', 1)
    assert.equal(calls.length, 2)
  })

  it('returns null when there is no users row, and does not cache the miss', async () => {
    row = null
    assert.equal(await loadActor(ENV, 'ghost', 0), null)
    assert.equal(await loadActor(ENV, 'ghost', 1), null)
    assert.equal(calls.length, 2)
  })
})
