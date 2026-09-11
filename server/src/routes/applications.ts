import { Hono } from 'hono'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { AppContext, DocSyncMessage, ApplicationImportResult } from '../types'
import {
  ApplicationSubmissionSchema,
  ApplicationUpdateSchema,
  ApplicationImportRequestSchema,
} from '../types'
import { authMiddleware, getDbUserRole, requireAdminMiddleware } from '../middleware/auth'
import { getSupabaseClient, getSupabaseServiceClient } from '../lib/supabase'
import { readBody } from '../lib/http'
import { driveFileIdFromUrl } from '../lib/drive'

const router = new Hono<AppContext>()

router.use('*', authMiddleware)

const COHORT = ['application', 'coffee_chat', 'group_showcase', 'decision']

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
  const [
    { data: app, error: appError },
    { data: responses, error: responsesError },
    { data: docs, error: docsError }
  ] = await Promise.all([
    supabase
      .from('applications')
      .select(`
        id, applicant_id, full_name, first_name, middle_name, last_name,
        email, phone, grad_year, standing, cohort, pool, majors, minor, gpa, gpa_type,
        hear_about, stage, status, submitted_at
      `)
      .eq('id', appId)
      .maybeSingle(),
    supabase
      .from('application_responses')
      .select('answer, question_id, questions(id, prompt, position)')
      .eq('application_id', appId),
    supabase
      .from('documents')
      .select('kind, storage_path, filename')
      .eq('application_id', appId)
  ])

  if (appError || !app) {
    throw new Error('Application not found')
  }

  if (responsesError) {
    throw new Error('Failed to load application responses')
  }

  if (docsError) {
    throw new Error('Failed to load application documents')
  }

  const formattedResponses = (responses || [])
    .map((r: any) => ({
      prompt_id: r.question_id || r.questions?.id,
      prompt: r.questions?.prompt || '',
      answer: r.answer || '',
      position: r.questions?.position ?? 0,
    }))
    .sort((a: any, b: any) => a.position - b.position)
    .map(({ position, ...rest }: any) => rest)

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

  const [payload, err] = await readBody(c, ApplicationSubmissionSchema)
  if (err) return err

  // Guard against applicant_id spoofing
  if (user.id !== payload.applicant_id) {
    return c.json(
      { detail: 'You can only submit an application for your own account' },
      403
    )
  }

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
    try {
      const adminSupabase = getSupabaseServiceClient(c.env)
      await adminSupabase.from('applications').delete().eq('id', appId)
    } catch {
      await supabase.from('applications').delete().eq('id', appId)
    }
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
        byte_size: payload.resume_byte_size ?? 1,
      })
    }
    if (payload.name_blocked_resume_filename) {
      docRows.push({
        application_id: appId,
        kind: 'name_blocked_resume',
        storage_path: cleanStoragePath(payload.name_blocked_resume_url, `${appId}/name_blocked_resume.pdf`),
        filename: payload.name_blocked_resume_filename,
        content_type: 'application/pdf',
        byte_size: payload.name_blocked_resume_byte_size ?? 1,
      })
    }
    if (payload.headshot_filename) {
      docRows.push({
        application_id: appId,
        kind: 'headshot',
        storage_path: `${appId}/headshot.jpg`,
        filename: payload.headshot_filename,
        content_type: 'image/jpeg',
        byte_size: payload.headshot_byte_size ?? 1,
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

  const [payload, err] = await readBody(c, ApplicationUpdateSchema)
  if (err) return err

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
      byte_size: payload.resume_byte_size ?? 1,
    })
  }
  if (payload.name_blocked_resume_filename) {
    docRows.push({
      application_id: appId,
      kind: 'name_blocked_resume',
      storage_path: cleanStoragePath(payload.name_blocked_resume_url, `${appId}/name_blocked_resume.pdf`),
      filename: payload.name_blocked_resume_filename,
      content_type: 'application/pdf',
      byte_size: payload.name_blocked_resume_byte_size ?? 1,
    })
  }
  if (payload.headshot_filename) {
    docRows.push({
      application_id: appId,
      kind: 'headshot',
      storage_path: `${appId}/headshot.jpg`,
      filename: payload.headshot_filename,
      content_type: 'image/jpeg',
      byte_size: payload.headshot_byte_size ?? 1,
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
router.post('/:id/advance', requireAdminMiddleware, async (c) => {
  const appId = c.req.param('id')
  const user = c.get('user')
  const token = c.get('token')
  const supabase = getSupabaseClient(c.env, token)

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

router.post('/import', requireAdminMiddleware, async (c) => {
  const user = c.get('user')
  const [payload, err] = await readBody(c, ApplicationImportRequestSchema)
  if (err) return err

  const { cycle_id, overwrite, rows } = payload
  const supabaseAdmin = getSupabaseServiceClient(c.env)

  // 1. Verify cycle exists
  const { data: cycle, error: cycleErr } = await supabaseAdmin
    .from('cycles')
    .select('id, term, year')
    .eq('id', cycle_id)
    .maybeSingle()

  if (cycleErr || !cycle) {
    return c.json({ ok: false, error: 'Cycle not found' }, 404)
  }

  // 2. Fetch existing applications for this cycle to detect duplicates
  const { data: existingApps, error: existingErr } = await supabaseAdmin
    .from('applications')
    .select('id, ucla_uid, email, applicant_id')
    .eq('cycle_id', cycle_id)

  if (existingErr) {
    return c.json({ ok: false, error: 'Failed to query existing applications' }, 500)
  }

  const existingByUid = new Map<string, string>()
  const existingByEmail = new Map<string, string>()
  const existingApplicant = new Map<string, string | null>()
  for (const app of (existingApps || [])) {
    if (app.ucla_uid) existingByUid.set(app.ucla_uid, app.id)
    if (app.email) existingByEmail.set(app.email.toLowerCase(), app.id)
    existingApplicant.set(app.id, app.applicant_id ?? null)
  }

  // 3. Pre-fetch matching users to link applicant_ids where they exist
  const allUids = rows.map(r => r.ucla_uid).filter(Boolean)
  const allEmails = rows.map(r => r.email.toLowerCase()).filter(Boolean)

  let matchedUsers: { id: string, ucla_uid: string, email: string }[] = []
  if (allUids.length > 0 || allEmails.length > 0) {
    // We do two queries because .or with IN is not directly supported cleanly with arrays without building a large string.
    // Instead we query by uids and emails separately or build a combined string.
    const uidQuery = allUids.length > 0 ? `ucla_uid.in.(${allUids.join(',')})` : ''
    const emailQuery = allEmails.length > 0 ? `email.in.(${allEmails.map(e => `"${e}"`).join(',')})` : ''
    
    const orCondition = [uidQuery, emailQuery].filter(Boolean).join(',')
    const { data: usersData } = await supabaseAdmin
      .from('users')
      .select('id, ucla_uid, email')
      .or(orCondition)

    if (usersData) {
      matchedUsers = usersData
    }
  }

  const userByUid = new Map<string, string>()
  const userByEmail = new Map<string, string>()
  for (const u of matchedUsers) {
    if (u.ucla_uid) userByUid.set(u.ucla_uid, u.id)
    if (u.email) userByEmail.set(u.email.toLowerCase(), u.id)
  }

  let created = 0
  let updated = 0
  let skipped = 0
  let enqueuedDocuments = 0
  const errors: { row: number; ucla_uid?: string; email?: string; message: string }[] = []
  const toEnqueue: DocSyncMessage[] = []

  const applicationsToUpsert: any[] = []
  const docsToUpsert: any[] = []
  const responsesToUpsert: any[] = []
  const eventsToInsert: any[] = []

  const seenInBatchUid = new Set<string>()
  const seenInBatchEmail = new Set<string>()

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const rowNum = i + 1
    const normalizedEmail = row.email.toLowerCase()

    // Deduplicate within the uploaded batch itself
    if (seenInBatchUid.has(row.ucla_uid)) {
      errors.push({ row: rowNum, ucla_uid: row.ucla_uid, email: row.email, message: 'Duplicate UCLA UID within spreadsheet batch' })
      skipped++
      continue
    }
    if (seenInBatchEmail.has(normalizedEmail)) {
      errors.push({ row: rowNum, ucla_uid: row.ucla_uid, email: row.email, message: 'Duplicate email within spreadsheet batch' })
      skipped++
      continue
    }
    seenInBatchUid.add(row.ucla_uid)
    seenInBatchEmail.add(normalizedEmail)

    const existingId = existingByUid.get(row.ucla_uid) || existingByEmail.get(normalizedEmail)
    const isExisting = Boolean(existingId)

    // Preservation of resubmission logic: skip if existing and overwrite is false
    if (isExisting && !overwrite) {
      skipped++
      continue
    }

    try {
      // Derive standing if not explicitly given
      let standing = row.standing
      if (!standing) {
        const cycleYear = cycle.year || new Date().getFullYear()
        const diff = row.grad_year - cycleYear
        if (diff <= 1) standing = 'senior'
        else if (diff === 2) standing = 'junior'
        else if (diff === 3) standing = 'sophomore'
        else standing = 'freshman'
      }

      // Derive gpa_type if not explicitly given
      const isFall = cycle.term?.toLowerCase().includes('fall')
      const gpaType = row.gpa_type || ((standing === 'freshman' && isFall) ? 'high_school' : 'college')

      // Pre-generate UUID for new applications so we can link children
      const appId = isExisting ? existingId! : crypto.randomUUID()
      // A bulk upsert sends the same columns for every row, so an unmatched row
      // would write applicant_id = null. Fall back to the existing link so an
      // overwrite never detaches an account from its application.
      const applicantId =
        userByUid.get(row.ucla_uid) ||
        userByEmail.get(normalizedEmail) ||
        (isExisting ? existingApplicant.get(appId) ?? null : null)

      // stage/status are deliberately absent: new rows take the column defaults
      // and an overwrite leaves an advanced candidate where they are. The service
      // key passes the stage trigger, so sending them would reset the candidate.
      applicationsToUpsert.push({
        id: appId,
        cycle_id,
        applicant_id: applicantId,
        first_name: row.first_name,
        middle_name: row.middle_name || null,
        last_name: row.last_name,
        email: normalizedEmail,
        phone: row.phone || null,
        ucla_uid: row.ucla_uid,
        grad_year: row.grad_year,
        standing,
        majors: row.majors,
        minor: row.minor || null,
        gpa: row.gpa,
        gpa_type: gpaType,
        submitted_at: new Date().toISOString(),
      })

      if (isExisting) updated++
      else created++

      const docConfigs = []
      if (row.resume_url) docConfigs.push({ kind: 'resume' as const, url: row.resume_url, ext: 'pdf', contentType: 'application/pdf' })
      if (row.name_blocked_resume_url) docConfigs.push({ kind: 'name_blocked_resume' as const, url: row.name_blocked_resume_url, ext: 'pdf', contentType: 'application/pdf' })
      if (row.headshot_url) docConfigs.push({ kind: 'headshot' as const, url: row.headshot_url, ext: 'jpg', contentType: 'image/jpeg' })

      for (const { kind, url, ext, contentType } of docConfigs) {
        const fileId = driveFileIdFromUrl(url)
        docsToUpsert.push({
          application_id: appId,
          kind,
          storage_path: `${appId}/${kind}.${ext}`,
          filename: `${kind}.${ext}`,
          content_type: contentType,
          byte_size: null,
          source_file_id: fileId,
          sync_status: fileId ? 'pending' : 'failed',
          sync_attempts: 0,
          sync_error: fileId ? null : 'not a Google Drive link, cannot be imported',
        })

        if (fileId) {
          toEnqueue.push({ application_id: appId, kind })
          enqueuedDocuments++
        }
      }

      // Queue Responses
      if (row.responses && Object.keys(row.responses).length > 0) {
        Object.entries(row.responses)
          .filter(([_, ans]) => ans && typeof ans === 'string' && ans.trim().length > 0)
          .forEach(([questionId, ans]) => {
            responsesToUpsert.push({
              application_id: appId,
              question_id: questionId,
              answer: ans.trim(),
            })
          })
      }

      // Queue Audit Event. Only a new row enters a stage; an overwrite changes
      // the form fields and leaves stage/status untouched, so it records none.
      eventsToInsert.push({
        application_id: appId,
        actor_id: user.id,
        to_stage: isExisting ? null : 'application',
        to_status: isExisting ? null : 'in_progress',
        note: isExisting ? 'Updated via CSV import' : 'Imported via CSV',
      })
    } catch (err: any) {
      errors.push({
        row: rowNum,
        ucla_uid: row.ucla_uid,
        email: row.email,
        message: err?.message || 'Error processing row',
      })
    }
  }

  // Execute Bulk Operations
  if (applicationsToUpsert.length > 0) {
    const { error: appErr } = await supabaseAdmin.from('applications').upsert(applicationsToUpsert, { onConflict: 'id' })
    if (appErr) return c.json({ ok: false, error: `Bulk applications upsert failed: ${appErr.message}` }, 500)
  }

  if (docsToUpsert.length > 0) {
    const { error: docErr } = await supabaseAdmin.from('documents').upsert(docsToUpsert, { onConflict: 'application_id,kind' })
    if (docErr) console.error(`Bulk documents upsert failed:`, docErr)
  }

  if (responsesToUpsert.length > 0) {
    const { error: respErr } = await supabaseAdmin.from('application_responses').upsert(responsesToUpsert, { onConflict: 'application_id,question_id' })
    if (respErr) console.error(`Bulk responses upsert failed:`, respErr)
  }

  if (eventsToInsert.length > 0) {
    const { error: evtErr } = await supabaseAdmin.from('application_events').insert(eventsToInsert)
    if (evtErr) console.error(`Bulk events insert failed:`, evtErr)
  }

  // Enqueue documents to Cloudflare Queue DOC_SYNC in batches of 100
  if (toEnqueue.length > 0 && c.env.DOC_SYNC) {
    for (let b = 0; b < toEnqueue.length; b += 100) {
      const chunk = toEnqueue.slice(b, b + 100)
      try {
        await c.env.DOC_SYNC.sendBatch(chunk.map((body) => ({ body })))
      } catch (err) {
        console.error('doc-sync: enqueue failed, rows left pending for reconcile sweep', err)
      }
    }
  }

  return c.json<ApplicationImportResult>({
    ok: errors.length === 0,
    total: rows.length,
    created,
    updated,
    skipped,
    enqueued_documents: enqueuedDocuments,
    errors,
  })
})

export default router
