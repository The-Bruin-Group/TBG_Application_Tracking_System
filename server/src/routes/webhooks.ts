import { Hono } from 'hono'
import type { AppContext } from '../types'
import { getSupabaseServiceClient } from '../lib/supabase'

const webhooksRouter = new Hono<AppContext>()

webhooksRouter.post('/google-form', async (c) => {
  const supabaseAdmin = getSupabaseServiceClient(c.env)
  
  // 1. Verify webhook secret
  const secret = c.req.header('x-webhook-secret') || new URL(c.req.url).searchParams.get('secret')
  if (!secret) {
    return c.json({ ok: false, error: 'Missing webhook secret' }, 401)
  }

  // Find active cycle and check secret
  const { data: cycle, error: cycleErr } = await supabaseAdmin
    .from('cycles')
    .select('id, name, webhook_secret, season, year')
    .eq('is_active', true)
    .single()

  if (cycleErr || !cycle) {
    return c.json({ ok: false, error: 'No active cycle found' }, 404)
  }

  if (cycle.webhook_secret !== secret) {
    return c.json({ ok: false, error: 'Invalid webhook secret' }, 403)
  }

  // 2. Parse Payload
  let payload: Record<string, any>
  try {
    payload = await c.req.json()
  } catch (e) {
    return c.json({ ok: false, error: 'Invalid JSON payload' }, 400)
  }

  // Fuzzy match function. Skips `file:` keys — those are File upload answers
  // carrying a bare Drive file ID, resolved by findDocument below, and a bare ID
  // is never a meaningful value for a scalar field.
  const findValue = (keywords: string[]): string | undefined => {
    for (const [key, val] of Object.entries(payload)) {
      if (key.toLowerCase().startsWith('file:')) continue
      const normKey = key.toLowerCase().trim()
      if (keywords.some((kw) => normKey.includes(kw))) {
        if (typeof val === 'string' && val.trim() !== '') return val.trim()
        if (typeof val === 'number') return String(val)
      }
    }
    return undefined
  }

  // Document questions matched so far. Every document question title contains
  // the word "resume", so without consuming matches the plain resume lookup can
  // re-match the name-blocked question (or vice versa, depending on the order
  // Apps Script happened to serialize the payload in) and one of the two
  // resumes goes missing. Resolve the blind variant first, then the plain one.
  const consumed = new Set<string>()

  /**
   * Resolves one document question to either a Drive file ID or a pasted URL.
   *
   * A File upload question answers with an array of Drive file IDs; the Apps
   * Script sends the first under a `file:` prefix. A text question answers with
   * whatever the applicant typed. Keeping the two in separate namespaces means
   * we never have to guess which one a value is.
   */
  const findDocument = (keywords: string[]): { fileId?: string; url?: string } | null => {
    for (const [key, val] of Object.entries(payload)) {
      if (consumed.has(key)) continue
      const isFile = key.toLowerCase().startsWith('file:')
      const title = (isFile ? key.slice(5) : key).toLowerCase().trim()
      if (!keywords.some((kw) => title.includes(kw))) continue
      if (typeof val !== 'string' || val.trim() === '') continue
      consumed.add(key)
      return isFile ? { fileId: val.trim() } : { url: val.trim() }
    }
    return null
  }

  // Extract fields
  const email = findValue(['email', 'e-mail'])?.toLowerCase()
  const uclaUid = findValue(['ucla id', 'uid', 'student id'])
  
  if (!email || !uclaUid) {
    return c.json({ ok: false, error: 'Email and UCLA UID are required' }, 400)
  }
  
  if (!/^[0-9]{9}$/.test(uclaUid)) {
    return c.json({ ok: false, error: 'Invalid UCLA UID format (must be 9 digits)' }, 400)
  }

  const firstName = findValue(['first name', 'first']) || email.split('@')[0]
  const lastName = findValue(['last name', 'last', 'surname']) || 'Applicant'
  const middleName = findValue(['middle name', 'middle']) || null
  const phone = findValue(['phone', 'mobile', 'cell']) || null
  
  let gradYearStr = findValue(['grad year', 'graduation', 'class of'])
  const gradYearMatch = gradYearStr?.match(/[0-9]{4}/)
  const gradYear = gradYearMatch ? parseInt(gradYearMatch[0], 10) : cycle.year + 4

  const standingStr = findValue(['standing', 'year in school'])?.toLowerCase() || ''
  let standing = 'freshman'
  if (gradYear - cycle.year >= 4) standing = 'freshman'
  else if (gradYear - cycle.year === 3) standing = 'sophomore'
  else if (gradYear - cycle.year === 2) standing = 'junior'
  else standing = 'senior'
  
  if (standingStr.includes('sophomore') || standingStr.includes('2nd')) standing = 'sophomore'
  if (standingStr.includes('junior') || standingStr.includes('3rd')) standing = 'junior'
  if (standingStr.includes('senior') || standingStr.includes('4th')) standing = 'senior'

  const majors = findValue(['major', 'field of study', 'course of study']) || 'Undeclared'
  const minor = findValue(['minor']) || null

  const gpaStr = findValue(['gpa', 'grade point'])
  const gpaMatch = gpaStr?.match(/[0-9]+\.?[0-9]*/)
  let gpa = gpaMatch ? parseFloat(gpaMatch[0]) : 3.50
  if (isNaN(gpa) || gpa < 0 || gpa > 4.3) gpa = 4.00

  const gpaTypeStr = findValue(['gpa type'])?.toLowerCase() || ''
  const gpaType = (standing === 'freshman' && cycle.season === 'fall') ? 'high_school' : 'college'
  
  // Blind first — see the note on `consumed`.
  const nameBlockedDoc = findDocument(['blind', 'block', 'redact'])
  const resumeDoc = findDocument(['resume', 'cv'])
  const headshotDoc = findDocument(['headshot', 'photo', 'picture'])

  // Find existing user by UCLA UID
  const { data: user } = await supabaseAdmin
    .from('users')
    .select('id')
    .eq('ucla_uid', uclaUid)
    .single()

  const applicantId = user?.id || null

  // Upsert application
  const { data: application, error: appErr } = await supabaseAdmin
    .from('applications')
    .upsert({
      cycle_id: cycle.id,
      applicant_id: applicantId,
      first_name: firstName,
      middle_name: middleName,
      last_name: lastName,
      email,
      phone,
      ucla_uid: uclaUid,
      grad_year: gradYear,
      standing,
      majors,
      minor,
      gpa,
      gpa_type: gpaType,
      stage: 'application',
      status: 'in_progress',
      submitted_at: new Date().toISOString()
    }, { onConflict: 'cycle_id,ucla_uid' })
    .select('id')
    .single()

  if (appErr || !application) {
    return c.json({ ok: false, error: 'Failed to upsert application', detail: appErr }, 500)
  }

  const appId = application.id

  // Documents (batched)
  //
  // A File upload question gives us a Drive file ID; a text question gives us
  // whatever link the applicant pasted. Both are recorded as a Drive URL here,
  // which keeps storage_path's shape unchanged. The queue work replaces this
  // with a dedicated source_file_id column and real bytes in Supabase Storage,
  // at which point the URL round-trip below goes away.
  const documentKinds = [
    { kind: 'resume', doc: resumeDoc, filename: 'Resume (Google Drive)', contentType: 'application/pdf' },
    { kind: 'name_blocked_resume', doc: nameBlockedDoc, filename: 'Redacted Resume (Google Drive)', contentType: 'application/pdf' },
    { kind: 'headshot', doc: headshotDoc, filename: 'Headshot (Google Drive)', contentType: 'image/jpeg' },
  ] as const

  const docsToUpsert = []
  for (const { kind, doc, filename, contentType } of documentKinds) {
    if (!doc) continue

    let storagePath: string
    if (doc.fileId) {
      storagePath = `https://drive.google.com/file/d/${doc.fileId}/view`
    } else if (doc.url && (doc.url.startsWith('http://') || doc.url.startsWith('https://'))) {
      storagePath = doc.url
    } else {
      continue
    }

    docsToUpsert.push({
      application_id: appId,
      kind,
      storage_path: storagePath,
      filename,
      content_type: contentType,
      byte_size: 1,
    })
  }

  if (docsToUpsert.length > 0) {
    await supabaseAdmin.from('documents').upsert(docsToUpsert, { onConflict: 'application_id,kind' })
  }

  // Responses (batched)
  const { data: questions } = await supabaseAdmin
    .from('questions')
    .select('id, key, prompt')
    .eq('cycle_id', cycle.id)
  
  if (questions && questions.length > 0) {
    const responsesToUpsert = []
    for (const q of questions) {
      // Find answer by key or prompt
      let ans = payload[q.key]
      if (!ans || typeof ans !== 'string' || ans.trim() === '') {
        ans = findValue([q.key.toLowerCase(), q.prompt.toLowerCase().substring(0, 15)])
      }
      
      if (ans && typeof ans === 'string' && ans.trim() !== '') {
        // `answer` is jsonb (migration 043); a written answer is stored as a
        // JSON string. word_count is recomputed by the compute_word_count
        // trigger, so we don't set it here.
        responsesToUpsert.push({
          application_id: appId,
          question_id: q.id,
          answer: ans.trim(),
        })
      }
    }

    if (responsesToUpsert.length > 0) {
      await supabaseAdmin
        .from('application_responses')
        .upsert(responsesToUpsert, { onConflict: 'application_id,question_id' })
    }
  }

  return c.json({
    ok: true,
    application_id: appId,
    email,
    ucla_uid: uclaUid
  })
})

export default webhooksRouter
