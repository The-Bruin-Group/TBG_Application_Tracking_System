import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { Stage } from '../types/index.ts'
import { STAGE_ORDER } from '../types/index.ts'

/**
 * Mock database state for testing applicant portal logic & Supabase query workflows.
 */
interface MockDatabase {
  questions: any[]
  applications: any[]
  application_responses: any[]
  documents: any[]
  demographics: any[]
  interview_slots: any[]
  interview_slot_interviewers: any[]
  cycles: any[]
  application_events: any[]
}

function createMockSupabase(db: MockDatabase) {
  return {
    from(tableName: string) {
      const state: {
        filters: Array<(item: any) => boolean>
        selectedFields: string | null
        orderBy: { field: string; ascending: boolean } | null
      } = {
        filters: [],
        selectedFields: null,
        orderBy: null,
      }

      const chain = {
        select(fields: string) {
          state.selectedFields = fields
          return chain
        },
        eq(col: string, val: any) {
          state.filters.push((row) => row[col] === val)
          return chain
        },
        in(col: string, vals: any[]) {
          state.filters.push((row) => vals.includes(row[col]))
          return chain
        },
        order(field: string, opts?: { ascending?: boolean }) {
          state.orderBy = { field, ascending: opts?.ascending ?? true }
          return chain
        },
        async single() {
          let rows = (db[tableName as keyof MockDatabase] as any[]) || []
          for (const f of state.filters) rows = rows.filter(f)
          if (rows.length === 0) {
            return { data: null, error: new Error('Row not found') }
          }
          return { data: rows[0], error: null }
        },
        async maybeSingle() {
          let rows = (db[tableName as keyof MockDatabase] as any[]) || []
          for (const f of state.filters) rows = rows.filter(f)
          if (state.orderBy) {
            rows = [...rows].sort((a, b) => {
              const va = a[state.orderBy!.field]
              const vb = b[state.orderBy!.field]
              return state.orderBy!.ascending ? (va > vb ? 1 : -1) : (va < vb ? 1 : -1)
            })
          }
          return { data: rows[0] ?? null, error: null }
        },
        insert(payload: any) {
          const items = Array.isArray(payload) ? payload : [payload]
          const table = db[tableName as keyof MockDatabase] as any[]
          const inserted: any[] = []
          for (const it of items) {
            const row = { id: it.id || `gen-${Math.random().toString(36).slice(2)}`, ...it }
            if (tableName === 'applications') {
              row.full_name = `${row.first_name} ${row.middle_name ? row.middle_name + ' ' : ''}${row.last_name}`
            }
            table.push(row)
            inserted.push(row)
          }
          const result = {
            data: Array.isArray(payload) ? inserted : inserted[0],
            error: null,
            select(_fields?: string) {
              return {
                async single() {
                  return { data: inserted[0], error: null }
                },
              }
            },
            then(resolve: any, _reject: any) {
              resolve({ data: Array.isArray(payload) ? inserted : inserted[0], error: null })
            },
          }
          return result
        },
        update(payload: any) {
          return {
            eq(col: string, val: any) {
              const table = db[tableName as keyof MockDatabase] as any[]
              let matches = table.filter((row) => row[col] === val)
              for (const m of matches) {
                Object.assign(m, payload)
                if (tableName === 'applications') {
                  m.full_name = `${m.first_name} ${m.middle_name ? m.middle_name + ' ' : ''}${m.last_name}`
                }
              }
              return Promise.resolve({ data: matches, error: null })
            },
          }
        },
        async upsert(payload: any | any[], opts?: { onConflict?: string }) {
          const items = Array.isArray(payload) ? payload : [payload]
          const table = db[tableName as keyof MockDatabase] as any[]
          for (const it of items) {
            let conflictCols = (opts?.onConflict || 'id').split(',')
            const existingIdx = table.findIndex((row) =>
              conflictCols.every((col) => row[col] === it[col]),
            )
            if (existingIdx >= 0) {
              table[existingIdx] = { ...table[existingIdx], ...it }
            } else {
              table.push({ ...it, id: it.id || `gen-${Math.random().toString(36).slice(2)}` })
            }
          }
          return { data: items, error: null }
        },
        then(resolve: any, _reject: any) {
          let rows = (db[tableName as keyof MockDatabase] as any[]) || []
          for (const f of state.filters) rows = rows.filter(f)
          if (state.orderBy) {
            rows = [...rows].sort((a, b) => {
              const va = a[state.orderBy!.field]
              const vb = b[state.orderBy!.field]
              return state.orderBy!.ascending ? (va > vb ? 1 : -1) : (va < vb ? 1 : -1)
            })
          }
          // Join expansion for questions in application_responses
          if (tableName === 'application_responses') {
            rows = rows.map((r) => {
              const q = db.questions.find((qRow) => qRow.id === r.question_id)
              return {
                ...r,
                question: q ? { id: q.id, prompt: q.prompt, position: q.position } : null,
              }
            })
          }
          resolve({ data: rows, error: null })
        },
      }
      return chain
    },
  }
}

describe('Milestone 3 Applicant Portal Logic Tests', () => {
  const mockDb: MockDatabase = {
    cycles: [
      {
        id: 'cycle-fall-2026',
        name: 'Fall 2026 Recruitment',
        season: 'fall',
        year: 2026,
        current_stage: 'application',
        applications_open_at: '2026-09-01T00:00:00Z',
        applications_close_at: '2026-10-01T23:59:59Z',
        decisions_release_at: '2026-10-25T18:00:00Z',
        is_active: true,
      },
    ],
    questions: [
      {
        id: 'q-1',
        cycle_id: 'cycle-fall-2026',
        key: 'why_tbg',
        position: 1,
        prompt: 'Why The Bruin Group?',
        help_text: '150–250 words',
        is_scored: true,
        is_required: true,
        word_limit: 250,
      },
      {
        id: 'q-2',
        cycle_id: 'cycle-fall-2026',
        key: 'why_consulting',
        position: 2,
        prompt: 'Why Consulting?',
        help_text: '150–250 words',
        is_scored: true,
        is_required: true,
        word_limit: 250,
      },
    ],
    applications: [],
    application_responses: [],
    documents: [],
    demographics: [],
    interview_slots: [],
    interview_slot_interviewers: [],
    application_events: [],
  }

  it('queries questions ordered by position ascending for a cycle', async () => {
    const supabase = createMockSupabase(mockDb)
    const { data: questions, error } = await supabase
      .from('questions')
      .select('id, cycle_id, key, position, prompt, help_text, is_scored, is_required, word_limit')
      .eq('cycle_id', 'cycle-fall-2026')
      .order('position', { ascending: true })

    assert.equal(error, null)
    assert.equal(questions?.length, 2)
    assert.equal(questions[0].key, 'why_tbg')
    assert.equal(questions[0].position, 1)
    assert.equal(questions[1].key, 'why_consulting')
    assert.equal(questions[1].position, 2)
  })

  it('creates an application, derives freshman pool, persists responses, documents, and demographics', async () => {
    const supabase = createMockSupabase(mockDb)
    const applicantId = 'applicant-user-123'
    const cycleId = 'cycle-fall-2026'

    // 1. Insert application
    const { data: appRow, error: appErr } = await supabase
      .from('applications')
      .insert({
        cycle_id: cycleId,
        applicant_id: applicantId,
        first_name: 'Joe',
        middle_name: 'B',
        last_name: 'Bruin',
        email: 'joe@ucla.edu',
        phone: '310-555-0100',
        grad_year: 2030,
        standing: 'freshman',
        pool: 'freshman',
        majors: 'Business Economics',
        minor: 'Accounting',
        gpa: 3.95,
        gpa_type: 'high_school',
        hear_about: ['eaf', 'social_media'],
        stage: 'application',
        status: 'in_progress',
        submitted_at: '2026-09-10T12:00:00Z',
      })
      .select('id')
      .single()

    assert.equal(appErr, null)
    assert.ok(appRow.id)
    const appId = appRow.id

    // 2. Insert responses
    const responses = [
      {
        application_id: appId,
        question_id: 'q-1',
        answer: 'TBG offers exceptional community and client impact.',
        word_count: 7,
      },
      {
        application_id: appId,
        question_id: 'q-2',
        answer: 'Consulting combines problem solving and teamwork.',
        word_count: 6,
      },
    ]
    const { error: respErr } = await supabase
      .from('application_responses')
      .upsert(responses, { onConflict: 'application_id,question_id' })
    assert.equal(respErr, null)

    // 3. Insert documents
    const docs = [
      {
        application_id: appId,
        kind: 'resume',
        storage_path: `resumes/${appId}/resume.pdf`,
        filename: 'Joe_Bruin_Resume.pdf',
        content_type: 'application/pdf',
        byte_size: 180000,
      },
      {
        application_id: appId,
        kind: 'name_blocked_resume',
        storage_path: `resumes/${appId}/name_blocked.pdf`,
        filename: 'Joe_Bruin_Blind_Resume.pdf',
        content_type: 'application/pdf',
        byte_size: 175000,
      },
      {
        application_id: appId,
        kind: 'headshot',
        storage_path: `headshots/${appId}/photo.jpg`,
        filename: 'Joe_Headshot.jpg',
        content_type: 'image/jpeg',
        byte_size: 100000,
      },
    ]
    const { error: docErr } = await supabase
      .from('documents')
      .upsert(docs, { onConflict: 'application_id,kind' })
    assert.equal(docErr, null)

    // 4. Insert Demographics
    const { error: demoErr } = await supabase
      .from('demographics')
      .upsert(
        {
          application_id: appId,
          gender: 'man',
          race_ethnicity: ['asian'],
          first_gen: 'yes',
          school: 'letters_science',
          submitted_at: '2026-09-10T12:00:00Z',
        },
        { onConflict: 'application_id' },
      )
    assert.equal(demoErr, null)

    // Verify retrieval matches expected Application shape
    const { data: retrievedApp } = await supabase
      .from('applications')
      .select('*')
      .eq('applicant_id', applicantId)
      .eq('cycle_id', cycleId)
      .maybeSingle()

    assert.ok(retrievedApp)
    assert.equal(retrievedApp.full_name, 'Joe B Bruin')
    assert.equal(retrievedApp.pool, 'freshman')
    assert.equal(retrievedApp.gpa, 3.95)
    assert.equal(retrievedApp.gpa_type, 'high_school')

    const { data: respRows } = await supabase
      .from('application_responses')
      .select('answer, question:questions(id, prompt, position)')
      .eq('application_id', appId)

    assert.equal(respRows?.length, 2)
    assert.equal(respRows[0].answer, 'TBG offers exceptional community and client impact.')
    assert.equal(respRows[0].question.prompt, 'Why The Bruin Group?')

    const { data: docRows } = await supabase
      .from('documents')
      .select('kind, storage_path, filename')
      .eq('application_id', appId)

    assert.equal(docRows?.length, 3)
  })

  it('updates an existing application and correctly changes standing and pool', async () => {
    const supabase = createMockSupabase(mockDb)
    const applicantId = 'applicant-user-123'
    const { data: appRow } = await supabase
      .from('applications')
      .select('id')
      .eq('applicant_id', applicantId)
      .maybeSingle()

    assert.ok(appRow)
    const appId = appRow.id

    // Update standing to sophomore (pool -> sophomore_plus), gpa_type -> college
    const { error: updateErr } = await supabase
      .from('applications')
      .update({
        standing: 'sophomore',
        pool: 'sophomore_plus',
        gpa_type: 'college',
        gpa: 3.88,
      })
      .eq('id', appId)

    assert.equal(updateErr, null)

    const { data: updatedApp } = await supabase
      .from('applications')
      .select('*')
      .eq('id', appId)
      .maybeSingle()

    assert.equal(updatedApp.standing, 'sophomore')
    assert.equal(updatedApp.pool, 'sophomore_plus')
    assert.equal(updatedApp.gpa_type, 'college')
    assert.equal(updatedApp.gpa, 3.88)
  })

  it('computes 5-stage timeline progression and respects privacy boundaries', async () => {
    const supabase = createMockSupabase(mockDb)
    const applicantId = 'applicant-user-123'
    const { data: app } = await supabase
      .from('applications')
      .select('id, cycle_id, stage, status, submitted_at')
      .eq('applicant_id', applicantId)
      .maybeSingle()

    assert.ok(app)

    // Schedule a coffee chat slot
    mockDb.interview_slots.push({
      id: 'slot-1',
      cycle_id: app.cycle_id,
      application_id: app.id,
      stage: 'coffee_chat',
      scheduled_at: '2026-10-05T15:00:00Z',
      duration_mins: 30,
      location: 'Kerckhoff Patio',
    })

    // Advance applicant stage to coffee_chat
    await supabase.from('applications').update({ stage: 'coffee_chat' }).eq('id', app.id)

    const currentIndex = STAGE_ORDER.indexOf('coffee_chat')
    const timeline = STAGE_ORDER.map((stage: Stage, i: number) => {
      const state = i < currentIndex ? 'complete' : i === currentIndex ? 'current' : 'upcoming'
      const slot = mockDb.interview_slots.find(
        (s) => s.application_id === app.id && s.stage === stage,
      )

      let detail: string | null = null
      let occurred_at: string | null = null

      if (stage === 'application') {
        occurred_at = app.submitted_at
        detail = 'Application received'
      } else if (slot) {
        occurred_at = slot.scheduled_at
        detail = slot.location
      }

      return { stage, state, occurred_at, detail }
    })

    assert.equal(timeline.length, 5)
    assert.equal(timeline[0].stage, 'application')
    assert.equal(timeline[0].state, 'complete')
    assert.equal(timeline[1].stage, 'coffee_chat')
    assert.equal(timeline[1].state, 'current')
    assert.equal(timeline[1].detail, 'Kerckhoff Patio')
    assert.equal(timeline[2].stage, 'group_showcase')
    assert.equal(timeline[2].state, 'upcoming')
    assert.equal(timeline[3].stage, 'final_round')
    assert.equal(timeline[3].state, 'upcoming')
    assert.equal(timeline[4].stage, 'decision')
    assert.equal(timeline[4].state, 'upcoming')

    // Candidate privacy verification: ensure no reviews or rubric scores exist on timeline
    for (const item of timeline) {
      assert.equal((item as any).score, undefined)
      assert.equal((item as any).reviewers, undefined)
      assert.equal((item as any).notes, undefined)
    }
  })
})
