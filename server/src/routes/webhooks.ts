import { Hono } from 'hono'
import type { AppContext, DocSyncMessage } from '../types'
import { getSupabaseServiceClient } from '../lib/supabase'
import { authMiddleware, requireAdminMiddleware } from '../middleware/auth'
import { driveAccessToken } from '../lib/drive'

/**
 * Pulls a Drive file id out of a link an applicant pasted into a text question.
 *
 * Only Drive links can be imported. Anything else — a Dropbox share, a personal
 * site — is recorded as a failed document with a readable reason rather than
 * silently dropped, so it surfaces on the sync health panel and someone can
 * chase the applicant while it still matters.
 */
function driveFileIdFromUrl(url?: string): string | null {
  if (!url) return null
  if (!/^https?:\/\/(drive|docs)\.google\.com\//i.test(url)) return null
  const match = url.match(/\/d\/([a-zA-Z0-9_-]+)/) || url.match(/[?&]id=([a-zA-Z0-9_-]+)/)
  return match?.[1] ?? null
}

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
  // Rows are written 'pending' carrying the FINAL object path and the Drive file
  // to fetch; the doc-sync consumer lands the bytes in the documents bucket and
  // flips them to 'ready'. Writing the real bucket path now — rather than a
  // Drive URL, as this did before — is what makes documents_bucket_read's join
  // to storage.objects.name correct from the moment the object appears.
  const documentKinds = [
    { kind: 'resume', doc: resumeDoc, ext: 'pdf', contentType: 'application/pdf' },
    { kind: 'name_blocked_resume', doc: nameBlockedDoc, ext: 'pdf', contentType: 'application/pdf' },
    { kind: 'headshot', doc: headshotDoc, ext: 'jpg', contentType: 'image/jpeg' },
  ] as const

  const docsToUpsert = []
  const toEnqueue: DocSyncMessage[] = []

  for (const { kind, doc, ext, contentType } of documentKinds) {
    if (!doc) continue

    // A file upload hands us the id directly; a pasted link has to be parsed.
    // Anything that is neither is not a document answer at all — ignore it.
    const isUrl = !!doc.url && /^https?:\/\//i.test(doc.url)
    if (!doc.fileId && !isUrl) continue

    const fileId = doc.fileId ?? driveFileIdFromUrl(doc.url)

    docsToUpsert.push({
      application_id: appId,
      kind,
      storage_path: `${appId}/${kind}.${ext}`,
      // Deterministic and information-free. The applicant's own filename is
      // never stored: for name_blocked_resume it would carry the very name
      // migrations 013/014 exist to hide, and documents_read lets members read
      // that row. Download names are composed at signed-URL time instead, from
      // data the caller is already authorised to see.
      filename: `${kind}.${ext}`,
      // The consumer corrects this from Drive's own Content-Type — a headshot
      // may well arrive as a PNG. The path extension stays as written because
      // the storage policy joins on the exact object name.
      content_type: contentType,
      byte_size: null,
      source_file_id: fileId,
      sync_status: fileId ? 'pending' : 'failed',
      sync_attempts: 0,
      sync_error: fileId ? null : 'not a Google Drive link, cannot be imported',
    })

    if (fileId) toEnqueue.push({ application_id: appId, kind })
  }

  if (docsToUpsert.length > 0) {
    await supabaseAdmin.from('documents').upsert(docsToUpsert, { onConflict: 'application_id,kind' })
  }

  // Best effort, deliberately. A documents row and its queue message cannot be
  // written in one transaction, so the row is the source of truth and the queue
  // is only the fast path — a failed send must not fail the webhook, or Apps
  // Script sees an error and the whole submission is lost. The reconcile sweep
  // re-enqueues anything left 'pending'.
  if (toEnqueue.length > 0 && c.env.DOC_SYNC) {
    try {
      await c.env.DOC_SYNC.sendBatch(toEnqueue.map((body) => ({ body })))
    } catch (err) {
      console.error('doc-sync: enqueue failed, rows left pending for the sweep', err)
    }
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

/**
 * GET /api/webhooks/drive-status — is the Google credential still alive?
 *
 * The document import depends on one refresh token for the shared Drive
 * account, and the two ways it dies are both silent and both routine: someone
 * changes that account's password, or revokes the app under its security
 * settings. Either one stops every import with no error anyone would see until a
 * reviewer opens an empty resume weeks later.
 *
 * `drive/v3/about` is enough to answer it. Because the files are owned by the
 * account we authenticate as — rather than shared into a service account — there
 * is no folder permission to check separately: if the token works, the files are
 * reachable.
 */
webhooksRouter.get('/drive-status', authMiddleware, requireAdminMiddleware, async (c) => {
  if (!c.env.GOOGLE_REFRESH_TOKEN) {
    return c.json({ ok: false, error: 'Google account is not connected yet.' })
  }

  try {
    const res = await fetch(
      'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)',
      { headers: { Authorization: `Bearer ${await driveAccessToken(c.env)}` } },
    )

    if (!res.ok) {
      return c.json({ ok: false, error: `Google refused the request (${res.status}).` })
    }

    const about = (await res.json()) as { user?: { emailAddress?: string } }
    return c.json({ ok: true, account: about.user?.emailAddress ?? null })
  } catch (err) {
    // The token mint itself failed — almost always a revoked or expired refresh
    // token. Report it, do not leak the underlying message to the browser.
    console.error('drive-status probe failed:', err)
    return c.json({ ok: false, error: 'Could not authenticate with Google.' })
  }
})

export default webhooksRouter
