import { Hono } from 'hono'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { AppContext } from '../types'
import {
  ApplicationSubmissionSchema,
  ApplicationUpdateSchema,
  StatusUpdateSchema,
} from '../types'
import { authMiddleware, getDbUserRole } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)

const COHORT = ['application', 'coffee_chat', 'group_showcase', 'decision']
const DECIDED_STATUSES = ['accepted', 'rejected']

const RESUME_BYTES = 184320
const NAME_BLOCKED_BYTES = 181248
const HEADSHOT_BYTES = 102400

function countWords(str: string | null | undefined): number {
  return (str || '').trim().split(/\s+/).filter(Boolean).length
}

function cleanStoragePath(raw: string | null | undefined, fallback: string): string {
  const val = (raw || '').trim()
  if (val && !val.startsWith('http') && !val.startsWith('blob:')) {
    return val
  }
  return fallback
}

async function loadApplication(supabase: SupabaseClient, appId: string) {
  const { data: app, error: appError } = await supabase
    .from('applications')
    .select(`
      id, applicant_id, full_name, first_name, middle_name, last_name,
      email, phone, grad_year, standing, majors, minor, gpa, gpa_type,
      hear_about, stage, status, submitted_at
    `)
    .eq('id', appId)
    .maybeSingle()

  if (appError || !app) {
    throw new Error('Application not found')
  }

  const { data: responses } = await supabase
    .from('application_responses')
    .select('answer, question_id, questions(id, prompt, position)')
    .eq('application_id', appId)

  const formattedResponses = (responses || [])
    .map((r: any) => ({
      prompt_id: r.question_id || r.questions?.id,
      prompt: r.questions?.prompt || '',
      answer: r.answer || '',
      position: r.questions?.position ?? 0,
    }))
    .sort((a: any, b: any) => a.position - b.position)
    .map(({ position, ...rest }: any) => rest)

  const { data: docs } = await supabase
    .from('documents')
    .select('kind, storage_path, filename')
    .eq('application_id', appId)

  const byKind: Record<string, any> = {}
  for (const d of docs || []) {
    byKind[d.kind] = d
  }

  return {
    id: app.id,
    applicant_id: app.applicant_id,
    full_name: app.full_name,
    first_name: app.first_name,
    middle_name: app.middle_name,
    last_name: app.last_name,
    email: app.email,
    phone: app.phone,
    grad_year: app.grad_year,
    standing: app.standing,
    major: app.majors,
    majors: app.majors,
    minor: app.minor,
    gpa: Number(app.gpa),
    gpa_type: app.gpa_type,
    hear_about: app.hear_about || [],
    submitted_at: app.submitted_at,
    stage: app.stage,
    status: app.status,
    resume_url: byKind['resume']?.storage_path || '',
    resume_filename: byKind['resume']?.filename || '',
    name_blocked_resume_url: byKind['name_blocked_resume']?.storage_path || '',
    name_blocked_resume_filename: byKind['name_blocked_resume']?.filename || '',
    headshot_filename: byKind['headshot']?.filename || '',
    responses: formattedResponses,
    assigned_reviewer_ids: [],
  }
}

/**
 * POST /api/applications: 5-table atomic application creation.
 */
router.post('/', async (c) => {
  const user = c.get('user')
  const token = c.get('token')
  const supabase = getSupabaseClient(c.env, token)

  let rawBody: unknown
  try {
    rawBody = await c.req.json()
  } catch {
    return c.json({ detail: 'Invalid JSON body' }, 422)
  }

  const parseResult = ApplicationSubmissionSchema.safeParse(rawBody)
  if (!parseResult.success) {
    return c.json({ detail: parseResult.error.issues }, 422)
  }

  const payload = parseResult.data

  // Guard against applicant_id spoofing
  if (user.id !== payload.applicant_id) {
    return c.json(
      { detail: 'You can only submit an application for your own account' },
      403
    )
  }

  const pool = payload.standing === 'freshman' ? 'freshman' : 'sophomore_plus'

  // 1. Insert into applications
  const { data: insertedApp, error: appError } = await supabase
    .from('applications')
    .insert({
      cycle_id: payload.cycle_id,
      applicant_id: payload.applicant_id,
      first_name: payload.first_name,
      middle_name: payload.middle_name,
      last_name: payload.last_name,
      email: payload.email,
      phone: payload.phone,
      grad_year: payload.grad_year,
      standing: payload.standing,
      pool,
      majors: payload.majors,
      minor: payload.minor,
      gpa: payload.gpa,
      gpa_type: payload.gpa_type,
      hear_about: payload.hear_about,
      stage: 'application',
      status: 'in_progress',
      submitted_at: new Date().toISOString(),
    })
    .select('id')
    .single()

  if (appError) {
    if (appError.code === '23505' || appError.message?.includes('duplicate key') || appError.message?.includes('already exists')) {
      return c.json({ detail: 'You already have an application in this cycle.' }, 409)
    }
    return c.json({ detail: appError.message }, 422)
  }

  const appId = insertedApp.id

  const cleanupAndFail = async (msg: string, code: number = 422) => {
    await supabase.from('applications').delete().eq('id', appId)
    return c.json({ detail: msg }, code as any)
  }

  try {
    // 2. Insert responses
    if (payload.responses && payload.responses.length > 0) {
      const responseRows = payload.responses
        .filter((r) => r.prompt_id)
        .map((r) => ({
          application_id: appId,
          question_id: r.prompt_id,
          answer: r.answer || '',
          word_count: countWords(r.answer),
        }))

      if (responseRows.length > 0) {
        const { error: respError } = await supabase
          .from('application_responses')
          .insert(responseRows)

        if (respError) throw respError
      }
    }

    // 3. Insert documents
    const docRows: any[] = []
    if (payload.resume_filename) {
      docRows.push({
        application_id: appId,
        kind: 'resume',
        storage_path: cleanStoragePath(payload.resume_url, `${appId}/resume.pdf`),
        filename: payload.resume_filename,
        content_type: 'application/pdf',
        byte_size: RESUME_BYTES,
      })
    }
    if (payload.name_blocked_resume_filename) {
      docRows.push({
        application_id: appId,
        kind: 'name_blocked_resume',
        storage_path: cleanStoragePath(payload.name_blocked_resume_url, `${appId}/name_blocked_resume.pdf`),
        filename: payload.name_blocked_resume_filename,
        content_type: 'application/pdf',
        byte_size: NAME_BLOCKED_BYTES,
      })
    }
    if (payload.headshot_filename) {
      docRows.push({
        application_id: appId,
        kind: 'headshot',
        storage_path: `${appId}/headshot.jpg`,
        filename: payload.headshot_filename,
        content_type: 'image/jpeg',
        byte_size: HEADSHOT_BYTES,
      })
    }

    if (docRows.length > 0) {
      const { error: docError } = await supabase.from('documents').insert(docRows)
      if (docError) throw docError
    }

    // 4. Insert demographics
    const demo = payload.demographics
    if (demo && (demo.gender || demo.race_ethnicity || demo.first_gen || demo.school)) {
      const { error: demoError } = await supabase.from('demographics').insert({
        application_id: appId,
        gender: demo.gender || 'undisclosed',
        race_ethnicity: demo.race_ethnicity || ['undisclosed'],
        first_gen: demo.first_gen || 'undisclosed',
        school: demo.school || 'undisclosed',
        submitted_at: new Date().toISOString(),
      })
      if (demoError) throw demoError
    }

    // 5. Insert audit event
    const { error: eventError } = await supabase.from('application_events').insert({
      application_id: appId,
      actor_id: user.id,
      to_stage: 'application',
      to_status: 'in_progress',
      note: 'Application submitted by candidate',
    })
    if (eventError) throw eventError

    const result = await loadApplication(supabase, appId)
    return c.json(result, 201)
  } catch (err: any) {
    return cleanupAndFail(err.message || 'Failed to submit application')
  }
})

/**
 * PATCH /api/applications/:id: Update application profile and responses.
 */
router.patch('/:id', async (c) => {
  const appId = c.req.param('id')
  const token = c.get('token')
  const supabase = getSupabaseClient(c.env, token)

  let rawBody: unknown
  try {
    rawBody = await c.req.json()
  } catch {
    return c.json({ detail: 'Invalid JSON body' }, 422)
  }

  const parseResult = ApplicationUpdateSchema.safeParse(rawBody)
  if (!parseResult.success) {
    return c.json({ detail: parseResult.error.issues }, 422)
  }

  const payload = parseResult.data

  // Fetch target under RLS
  const { data: current, error: fetchError } = await supabase
    .from('applications')
    .select('id, applicant_id, cycle_id, standing')
    .eq('id', appId)
    .maybeSingle()

  if (fetchError || !current) {
    return c.json({ detail: 'Application not found' }, 404)
  }

  const role = await getDbUserRole(c)
  const user = c.get('user')
  if (role !== 'admin' && current.applicant_id !== user.id) {
    return c.json({ detail: 'Application not found' }, 404) // mask existence
  }

  // Standing locked check: reject changes to standing
  if (payload.standing !== undefined && payload.standing !== null && payload.standing !== current.standing) {
    return c.json(
      { detail: "standing can't be changed after submission; contact an admin." },
      422
    )
  }

  // Build profile update fields (never include standing/pool)
  const profileUpdates: Record<string, any> = {
    updated_at: new Date().toISOString(),
  }

  if (payload.first_name !== undefined) profileUpdates.first_name = payload.first_name
  if (payload.middle_name !== undefined) profileUpdates.middle_name = payload.middle_name
  if (payload.last_name !== undefined) profileUpdates.last_name = payload.last_name
  if (payload.email !== undefined) profileUpdates.email = payload.email
  if (payload.phone !== undefined) profileUpdates.phone = payload.phone
  if (payload.grad_year !== undefined) profileUpdates.grad_year = payload.grad_year
  if (payload.majors !== undefined) profileUpdates.majors = payload.majors
  if (payload.minor !== undefined) profileUpdates.minor = payload.minor
  if (payload.gpa !== undefined) profileUpdates.gpa = payload.gpa
  if (payload.gpa_type !== undefined) profileUpdates.gpa_type = payload.gpa_type
  if (payload.hear_about !== undefined) profileUpdates.hear_about = payload.hear_about

  const { error: updateError } = await supabase
    .from('applications')
    .update(profileUpdates)
    .eq('id', appId)

  if (updateError) {
    if (updateError.message?.includes('closed')) {
      return c.json({ detail: 'applications are closed for this cycle.' }, 403)
    }
    return c.json({ detail: updateError.message }, 422)
  }

  // Upsert responses
  if (payload.responses !== undefined) {
    const responseRows = payload.responses
      .filter((r) => r.prompt_id)
      .map((r) => ({
        application_id: appId,
        question_id: r.prompt_id,
        answer: r.answer || '',
        word_count: countWords(r.answer),
        updated_at: new Date().toISOString(),
      }))

    if (responseRows.length > 0) {
      const { error: respError } = await supabase
        .from('application_responses')
        .upsert(responseRows, { onConflict: 'application_id,question_id' })

      if (respError) {
        return c.json({ detail: respError.message }, 422)
      }
    }
  }

  // Upsert documents
  const docRows: any[] = []
  if (payload.resume_filename) {
    docRows.push({
      application_id: appId,
      kind: 'resume',
      storage_path: cleanStoragePath(payload.resume_url, `${appId}/resume.pdf`),
      filename: payload.resume_filename,
      content_type: 'application/pdf',
      byte_size: RESUME_BYTES,
    })
  }
  if (payload.name_blocked_resume_filename) {
    docRows.push({
      application_id: appId,
      kind: 'name_blocked_resume',
      storage_path: cleanStoragePath(payload.name_blocked_resume_url, `${appId}/name_blocked_resume.pdf`),
      filename: payload.name_blocked_resume_filename,
      content_type: 'application/pdf',
      byte_size: NAME_BLOCKED_BYTES,
    })
  }
  if (payload.headshot_filename) {
    docRows.push({
      application_id: appId,
      kind: 'headshot',
      storage_path: `${appId}/headshot.jpg`,
      filename: payload.headshot_filename,
      content_type: 'image/jpeg',
      byte_size: HEADSHOT_BYTES,
    })
  }

  if (docRows.length > 0) {
    const { error: docError } = await supabase
      .from('documents')
      .upsert(docRows, { onConflict: 'application_id,kind' })

    if (docError) {
      return c.json({ detail: docError.message }, 422)
    }
  }

  // Upsert demographics
  const demo = payload.demographics
  if (demo && (demo.gender || demo.race_ethnicity || demo.first_gen || demo.school)) {
    const { error: demoError } = await supabase
      .from('demographics')
      .upsert(
        {
          application_id: appId,
          gender: demo.gender || 'undisclosed',
          race_ethnicity: demo.race_ethnicity || ['undisclosed'],
          first_gen: demo.first_gen || 'undisclosed',
          school: demo.school || 'undisclosed',
        },
        { onConflict: 'application_id' }
      )

    if (demoError) {
      return c.json({ detail: demoError.message }, 422)
    }
  }

  try {
    const result = await loadApplication(supabase, appId)
    return c.json(result)
  } catch (err: any) {
    return c.json({ detail: err.message || 'Failed to read updated application' }, 500)
  }
})

/**
 * POST /api/applications/:id/advance: Admin advance stage.
 */
router.post('/:id/advance', async (c) => {
  const appId = c.req.param('id')
  const user = c.get('user')
  const token = c.get('token')
  const supabase = getSupabaseClient(c.env, token)

  const role = await getDbUserRole(c)
  if (role !== 'admin') {
    return c.json({ detail: 'admin only' }, 403)
  }

  const { data: current, error: fetchError } = await supabase
    .from('applications')
    .select('stage, status')
    .eq('id', appId)
    .maybeSingle()

  if (fetchError || !current) {
    return c.json({ detail: 'Application not found' }, 404)
  }

  const currentIndex = COHORT.indexOf(current.stage)
  if (currentIndex === -1 || currentIndex >= COHORT.length - 1) {
    return c.json({ stage: current.stage, status: current.status })
  }

  const nextStage = COHORT[currentIndex + 1]

  const { error: updateError } = await supabase
    .from('applications')
    .update({ stage: nextStage, status: 'in_progress' })
    .eq('id', appId)

  if (updateError) {
    return c.json({ detail: updateError.message }, 422)
  }

  await supabase.from('application_events').insert({
    application_id: appId,
    actor_id: user.id,
    from_stage: current.stage,
    to_stage: nextStage,
    from_status: current.status,
    to_status: 'in_progress',
  })

  return c.json({ stage: nextStage, status: 'in_progress' })
})

/**
 * POST /api/applications/:id/status: Admin set status.
 */
router.post('/:id/status', async (c) => {
  const appId = c.req.param('id')
  const user = c.get('user')
  const token = c.get('token')
  const supabase = getSupabaseClient(c.env, token)

  const role = await getDbUserRole(c)
  if (role !== 'admin') {
    return c.json({ detail: 'admin only' }, 403)
  }

  let rawBody: unknown
  try {
    rawBody = await c.req.json()
  } catch {
    return c.json({ detail: 'Invalid JSON body' }, 422)
  }

  const parseResult = StatusUpdateSchema.safeParse(rawBody)
  if (!parseResult.success) {
    return c.json({ detail: parseResult.error.issues }, 422)
  }

  const { status } = parseResult.data

  const { data: current, error: fetchError } = await supabase
    .from('applications')
    .select('stage, status')
    .eq('id', appId)
    .maybeSingle()

  if (fetchError || !current) {
    return c.json({ detail: 'Application not found' }, 404)
  }

  const toStage = DECIDED_STATUSES.includes(status) ? 'decision' : current.stage

  const { error: updateError } = await supabase
    .from('applications')
    .update({ status, stage: toStage })
    .eq('id', appId)

  if (updateError) {
    return c.json({ detail: updateError.message }, 422)
  }

  await supabase.from('application_events').insert({
    application_id: appId,
    actor_id: user.id,
    from_stage: current.stage,
    to_stage: toStage,
    from_status: current.status,
    to_status: status,
  })

  return c.json({ stage: toStage, status })
})

export default router
