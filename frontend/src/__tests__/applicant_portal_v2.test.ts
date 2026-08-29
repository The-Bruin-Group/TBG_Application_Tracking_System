import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type {
  ApplicationStatus,
  DocumentKind,
  Standing,
  Stage,
} from '../types/index.ts'
import { STAGE_ORDER } from '../types/index.ts'

export function countWords(text: string): number {
  const cleaned = text.normalize('NFC').replace(/[\u200B-\u200D\uFEFF]/g, '')
  return (cleaned.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) ?? []).length
}

describe('Applicant Portal V2 Test Suite', () => {
  // -------------------------------------------------------------------------
  // 1. Word Count & Unicode Cleaning
  // -------------------------------------------------------------------------
  describe('Word Count Engine', () => {
    it('accurately parses standard English sentences and word boundaries', () => {
      assert.equal(countWords(''), 0)
      assert.equal(countWords('   \n\t  '), 0)
      assert.equal(countWords('The Bruin Group'), 3)
      assert.equal(countWords('Client-focused management consulting at UCLA.'), 5)
    })

    it('strips zero-width characters that slip in from Google Docs', () => {
      assert.equal(countWords('Zero\u200Bwidth\u200Cspaces\u200Dtest\uFEFFdone'), 1)
      assert.equal(countWords('Zero \u200Bwidth \u200Cspaces \u200Dtest \uFEFFdone'), 5)
    })
  })

  // -------------------------------------------------------------------------
  // 2. Multi-Step Form Wizard Validation
  // -------------------------------------------------------------------------
  describe('Form Step Validation Rules', () => {
    function validateStep1(form: {
      first_name: string
      last_name: string
      email: string
      phone: string
      grad_year: number
      standing: Standing | ''
      majors: string
      gpa: number
    }) {
      return (
        Boolean(form.first_name.trim()) &&
        Boolean(form.last_name.trim()) &&
        Boolean(form.email.trim()) &&
        Boolean(form.phone.trim()) &&
        Boolean(form.grad_year) &&
        Boolean(form.standing) &&
        Boolean(form.majors.trim()) &&
        form.gpa > 0 &&
        form.gpa <= 4.3
      )
    }

    function validateStep2(
      questions: Array<{ id: string; key: string; is_required: boolean; word_limit?: number | null }>,
      responses: Record<string, string>,
    ) {
      return questions.every((q) => {
        const answer = responses[q.id] ?? responses[q.key] ?? ''
        const words = countWords(answer)
        const maxLimit = q.word_limit || 250
        if (q.is_required) {
          return words >= 1 && words <= maxLimit
        }
        return words <= maxLimit
      })
    }

    function validateStep3(form: {
      resume_filename: string
      name_blocked_resume_filename: string
      headshot_filename: string
    }) {
      return (
        Boolean(form.resume_filename.trim()) &&
        Boolean(form.name_blocked_resume_filename.trim()) &&
        Boolean(form.headshot_filename.trim())
      )
    }

    it('validates Step 1 required fields correctly', () => {
      const validForm = {
        first_name: 'Jane',
        last_name: 'Bruin',
        email: 'jane@ucla.edu',
        phone: '310-555-0199',
        grad_year: 2028,
        standing: 'freshman' as Standing,
        majors: 'Economics',
        gpa: 3.9,
      }
      assert.equal(validateStep1(validForm), true)

      // Invalid GPA
      assert.equal(validateStep1({ ...validForm, gpa: 0 }), false)
      assert.equal(validateStep1({ ...validForm, gpa: 4.5 }), false)

      // Missing standing
      assert.equal(validateStep1({ ...validForm, standing: '' }), false)

      // Missing major
      assert.equal(validateStep1({ ...validForm, majors: '   ' }), false)
    })

    it('validates Step 2 dynamic essays within word limits', () => {
      const questions = [
        { id: 'q1', key: 'q1', is_required: true, word_limit: 250 },
        { id: 'q2', key: 'q2', is_required: false, word_limit: 100 },
      ]

      assert.equal(validateStep2(questions, { q1: 'TBG is my top choice.' }), true)
      assert.equal(validateStep2(questions, { q1: '' }), false) // required empty

      const over250 = Array.from({ length: 251 }, (_, i) => `word${i}`).join(' ')
      assert.equal(validateStep2(questions, { q1: over250 }), false) // over limit
    })

    it('validates Step 3 document attachments', () => {
      const validDocs = {
        resume_filename: 'resume.pdf',
        name_blocked_resume_filename: 'blind_resume.pdf',
        headshot_filename: 'photo.jpg',
      }
      assert.equal(validateStep3(validDocs), true)
      assert.equal(validateStep3({ ...validDocs, resume_filename: '' }), false)
      assert.equal(validateStep3({ ...validDocs, name_blocked_resume_filename: '' }), false)
      assert.equal(validateStep3({ ...validDocs, headshot_filename: '' }), false)
    })
  })

  // -------------------------------------------------------------------------
  // 3. Direct Storage Upload Specs & Path Conventions
  // -------------------------------------------------------------------------
  describe('Storage Upload Paths & Mime Type Validation', () => {
    function getStoragePath(applicationId: string, kind: DocumentKind, filename: string) {
      const isPdf = kind === 'resume' || kind === 'name_blocked_resume'
      const ext = filename.split('.').pop()?.toLowerCase() || (isPdf ? 'pdf' : 'jpg')
      const normalizedExt = isPdf ? 'pdf' : ext === 'jpeg' ? 'jpg' : ext
      return `${applicationId}/${kind}.${normalizedExt}`
    }

    it('generates correct path convention matching migration 013 storage policies', () => {
      const appId = 'd3b07384-d113-41a4-9270-36916a695b28'
      assert.equal(getStoragePath(appId, 'resume', 'my_resume.pdf'), `${appId}/resume.pdf`)
      assert.equal(
        getStoragePath(appId, 'name_blocked_resume', 'blind_resume.pdf'),
        `${appId}/name_blocked_resume.pdf`,
      )
      assert.equal(getStoragePath(appId, 'headshot', 'portrait.jpeg'), `${appId}/headshot.jpg`)
      assert.equal(getStoragePath(appId, 'headshot', 'portrait.png'), `${appId}/headshot.png`)
    })
  })

  // -------------------------------------------------------------------------
  // 4. Decision & Status State Machines
  // -------------------------------------------------------------------------
  describe('Applicant Progress & Decision State Messaging', () => {
    function deriveDecisionState(
      stage: Stage,
      status: ApplicationStatus,
      cycleStage: Stage,
    ) {
      if (status === 'withdrawn') return 'withdrawn'
      if (status === 'rejected') return 'rejected'
      if (status === 'accepted') return 'accepted'
      if (cycleStage === 'decision' && status === 'in_progress') return 'pending_decision'
      return 'active'
    }

    it('correctly maps candidate status to presentation state', () => {
      assert.equal(deriveDecisionState('application', 'in_progress', 'application'), 'active')
      assert.equal(deriveDecisionState('coffee_chat', 'in_progress', 'coffee_chat'), 'active')
      assert.equal(deriveDecisionState('decision', 'in_progress', 'decision'), 'pending_decision')
      assert.equal(deriveDecisionState('decision', 'rejected', 'decision'), 'rejected')
      assert.equal(deriveDecisionState('decision', 'accepted', 'decision'), 'accepted')
      assert.equal(deriveDecisionState('coffee_chat', 'withdrawn', 'coffee_chat'), 'withdrawn')
    })
  })

  // -------------------------------------------------------------------------
  // 5. Withdrawal & Contact Info Update RPC Logic
  // -------------------------------------------------------------------------
  describe('Candidate Self-Service Actions', () => {
    interface MockApplicationRecord {
      id: string
      applicant_id: string
      cycle_id: string
      email: string
      phone: string | null
      status: ApplicationStatus
      events: Array<{ note: string; from_status: string; to_status: string }>
    }

    function mockWithdrawMyApplication(
      app: MockApplicationRecord,
      currentUserId: string,
      reason?: string,
    ) {
      if (app.applicant_id !== currentUserId) {
        throw new Error('Unauthorized')
      }
      if (app.status === 'withdrawn') {
        return { ok: true, already_withdrawn: true }
      }
      const prevStatus = app.status
      app.status = 'withdrawn'
      app.events.push({
        note: reason || 'Application withdrawn by candidate',
        from_status: prevStatus,
        to_status: 'withdrawn',
      })
      return { ok: true, status: 'withdrawn' }
    }

    function mockUpdateContactInfo(
      app: MockApplicationRecord,
      currentUserId: string,
      newEmail: string,
      newPhone?: string,
    ) {
      if (app.applicant_id !== currentUserId) {
        throw new Error('Unauthorized')
      }
      if (app.status === 'withdrawn') {
        throw new Error('Cannot update withdrawn application')
      }
      if (!newEmail || !newEmail.trim()) {
        throw new Error('Email is required')
      }
      app.email = newEmail.trim().toLowerCase()
      app.phone = newPhone?.trim() || null
      return { ok: true }
    }

    it('withdraws application and logs event atomically', () => {
      const app: MockApplicationRecord = {
        id: 'app-1',
        applicant_id: 'user-123',
        cycle_id: 'cycle-2026',
        email: 'user@ucla.edu',
        phone: '310-555-0100',
        status: 'in_progress',
        events: [],
      }

      const res = mockWithdrawMyApplication(app, 'user-123', 'Accepted another internship')
      assert.equal(res.ok, true)
      assert.equal(app.status, 'withdrawn')
      assert.equal(app.events.length, 1)
      assert.equal(app.events[0].note, 'Accepted another internship')
    })

    it('rejects unauthorized withdrawal from other users', () => {
      const app: MockApplicationRecord = {
        id: 'app-1',
        applicant_id: 'user-123',
        cycle_id: 'cycle-2026',
        email: 'user@ucla.edu',
        phone: '310-555-0100',
        status: 'in_progress',
        events: [],
      }

      assert.throws(() => mockWithdrawMyApplication(app, 'attacker-user'), /Unauthorized/)
      assert.equal(app.status, 'in_progress')
    })

    it('updates email and phone contact info cleanly', () => {
      const app: MockApplicationRecord = {
        id: 'app-1',
        applicant_id: 'user-123',
        cycle_id: 'cycle-2026',
        email: 'user@ucla.edu',
        phone: '310-555-0100',
        status: 'in_progress',
        events: [],
      }

      mockUpdateContactInfo(app, 'user-123', ' NEW_EMAIL@UCLA.EDU ', ' 310-555-9999 ')
      assert.equal(app.email, 'new_email@ucla.edu')
      assert.equal(app.phone, '310-555-9999')
    })
  })

  // -------------------------------------------------------------------------
  // 6. Application Submission & Responses RLS Policy Simulation
  // -------------------------------------------------------------------------
  describe('Application Submission & Responses RLS Invariants', () => {
    function canWriteResponses(
      currentUser: { id: string; role: string },
      app: { id: string; applicant_id: string; cycle_id: string; submitted_at: string | null },
      cycle: { id: string; applications_close_at: string | null },
      now: Date = new Date(),
    ): boolean {
      if (currentUser.role === 'admin') return true
      if (app.applicant_id !== currentUser.id) return false
      if (cycle.applications_close_at && now > new Date(cycle.applications_close_at)) return false
      return true
    }

    it('permits immediate responses insert during submission when submitted_at is timestamped', () => {
      const user = { id: 'user-abc', role: 'applicant' }
      const cycle = { id: 'cycle-1', applications_close_at: '2026-10-01T23:59:59Z' }
      const app = {
        id: 'app-xyz',
        applicant_id: 'user-abc',
        cycle_id: 'cycle-1',
        submitted_at: new Date().toISOString(), // Already timestamped on application row insert
      }

      // Migration 030 logic: allows writing responses as long as cycle is open
      assert.equal(canWriteResponses(user, app, cycle), true)
    })

    it('permits editing responses before cycle deadline', () => {
      const user = { id: 'user-abc', role: 'applicant' }
      const cycle = { id: 'cycle-1', applications_close_at: '2026-10-01T23:59:59Z' }
      const app = {
        id: 'app-xyz',
        applicant_id: 'user-abc',
        cycle_id: 'cycle-1',
        submitted_at: '2026-09-01T12:00:00Z',
      }

      assert.equal(canWriteResponses(user, app, cycle, new Date('2026-09-15T00:00:00Z')), true)
    })

    it('locks and rejects edits after cycle deadline', () => {
      const user = { id: 'user-abc', role: 'applicant' }
      const cycle = { id: 'cycle-1', applications_close_at: '2026-10-01T23:59:59Z' }
      const app = {
        id: 'app-xyz',
        applicant_id: 'user-abc',
        cycle_id: 'cycle-1',
        submitted_at: '2026-09-01T12:00:00Z',
      }

      assert.equal(canWriteResponses(user, app, cycle, new Date('2026-10-02T00:00:01Z')), false)
    })

    it('strictly forbids other applicants from writing to candidate responses', () => {
      const attacker = { id: 'attacker-123', role: 'applicant' }
      const cycle = { id: 'cycle-1', applications_close_at: '2026-10-01T23:59:59Z' }
      const app = {
        id: 'app-xyz',
        applicant_id: 'user-abc',
        cycle_id: 'cycle-1',
        submitted_at: '2026-09-01T12:00:00Z',
      }

      assert.equal(canWriteResponses(attacker, app, cycle), false)
    })
  })

  // -------------------------------------------------------------------------
  // 7. Applicant Account Deletion & Data Purge Invariants (Migration 032)
  // -------------------------------------------------------------------------
  describe('Applicant Account Deletion & Data Purge Invariants', () => {
    interface DatabaseState {
      users: { id: string; role: string; email: string }[]
      applications: { id: string; applicant_id: string }[]
      responses: { application_id: string; answer: string }[]
      demographics: { application_id: string; gender: string }[]
      documents: { application_id: string; storage_path: string }[]
      storage_objects: { bucket_id: string; name: string }[]
    }

    function mockDeleteMyAccount(
      db: DatabaseState,
      authUserId: string | null,
    ): { ok: boolean; deleted_user_id?: string; error?: string } {
      if (!authUserId) {
        throw new Error('not authenticated')
      }

      const user = db.users.find((u) => u.id === authUserId)
      if (!user) {
        throw new Error('user not found')
      }

      if (user.role !== 'applicant') {
        throw new Error('staff accounts cannot be self-deleted via applicant portal')
      }

      const userApps = db.applications.filter((a) => a.applicant_id === authUserId)
      const userAppIds = new Set(userApps.map((a) => a.id))

      // Delete storage blobs
      db.storage_objects = db.storage_objects.filter((obj) => {
        const prefix = obj.name.split('/')[0]
        return prefix !== authUserId && !userAppIds.has(prefix)
      })

      // Cascade delete application child rows
      db.responses = db.responses.filter((r) => !userAppIds.has(r.application_id))
      db.demographics = db.demographics.filter((d) => !userAppIds.has(d.application_id))
      db.documents = db.documents.filter((doc) => !userAppIds.has(doc.application_id))

      // Delete applications
      db.applications = db.applications.filter((a) => a.applicant_id !== authUserId)

      // Delete user
      db.users = db.users.filter((u) => u.id !== authUserId)

      return { ok: true, deleted_user_id: authUserId }
    }

    it('successfully purges an applicant user and cascades all related rows & storage files', () => {
      const db: DatabaseState = {
        users: [
          { id: 'user-1', role: 'applicant', email: 'applicant@ucla.edu' },
          { id: 'user-2', role: 'admin', email: 'admin@tbg.com' },
        ],
        applications: [{ id: 'app-1', applicant_id: 'user-1' }],
        responses: [{ application_id: 'app-1', answer: 'Essay answer' }],
        demographics: [{ application_id: 'app-1', gender: 'female' }],
        documents: [{ application_id: 'app-1', storage_path: 'app-1/resume.pdf' }],
        storage_objects: [
          { bucket_id: 'documents', name: 'app-1/resume.pdf' },
          { bucket_id: 'documents', name: 'app-1/headshot.jpg' },
          { bucket_id: 'documents', name: 'other-app/resume.pdf' },
        ],
      }

      const res = mockDeleteMyAccount(db, 'user-1')
      assert.equal(res.ok, true)
      assert.equal(res.deleted_user_id, 'user-1')

      // Assert user and apps deleted
      assert.equal(db.users.some((u) => u.id === 'user-1'), false)
      assert.equal(db.applications.some((a) => a.applicant_id === 'user-1'), false)
      assert.equal(db.responses.length, 0)
      assert.equal(db.demographics.length, 0)
      assert.equal(db.documents.length, 0)

      // Assert candidate storage objects removed, but other objects preserved
      assert.equal(db.storage_objects.length, 1)
      assert.equal(db.storage_objects[0].name, 'other-app/resume.pdf')
    })

    it('rejects self-deletion if user is an admin or staff member', () => {
      const db: DatabaseState = {
        users: [{ id: 'admin-1', role: 'admin', email: 'admin@tbg.com' }],
        applications: [],
        responses: [],
        demographics: [],
        documents: [],
        storage_objects: [],
      }

      assert.throws(
        () => mockDeleteMyAccount(db, 'admin-1'),
        /staff accounts cannot be self-deleted/,
      )
    })

    it('rejects unauthenticated account deletion requests', () => {
      const db: DatabaseState = {
        users: [],
        applications: [],
        responses: [],
        demographics: [],
        documents: [],
        storage_objects: [],
      }

      assert.throws(() => mockDeleteMyAccount(db, null), /not authenticated/)
    })
  })
})

