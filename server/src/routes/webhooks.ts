import { Hono } from 'hono'
import type { AppContext, DocSyncMessage, GpaType, HearAbout, Standing } from '../types'
import { CycleOptionalQuerySchema, CycleQuerySchema } from '../types'
import { readBody, readQuery } from '../lib/http'
import { rotateWebhookSecret, webhookConfig } from '../data/cycles'
import { authMiddleware } from '../middleware/auth'
import { actorMiddleware } from '../authz/actor'
import { requireAdmin } from '../authz/policies'
import { driveAccessToken, driveConfigured, driveFileIdFromUrl } from '../lib/drive'
import {
  cycleQuestions,
  deriveGpaType,
  deriveStanding,
  driveDocumentRow,
  findActiveCycle,
  upsertFormApplication,
  upsertFormDocuments,
  upsertFormResponses,
} from '../data/intake'

/**
 * Words a standing question's answer may use, checked in this order.
 *
 * The inline derivation this sits beside had no freshman branch at all, so a
 * form that *did* ask for standing and was answered "Freshman" fell through to
 * the derived value — harmless while the two agreed, wrong the moment they did
 * not.
 */
const STANDING_WORDS: [Standing, string[]][] = [
  ['freshman', ['freshman', 'first-year', 'first year', '1st']],
  ['sophomore', ['sophomore', '2nd']],
  ['junior', ['junior', '3rd']],
  ['senior', ['senior', '4th']],
]

/**
 * How an answer to "how did you hear about us" maps onto the `hear_about`
 * enum, most specific phrase first.
 *
 * The column is `hear_about[]` — an array of a Postgres ENUM — so this mapping
 * has to be TOTAL. A fragment passed through as raw text is not a cosmetic
 * wart: PostgREST refuses the whole row, the webhook answers 500, and the
 * applicant's entire submission is lost over one unrecognised option. Anything
 * unmatched, including whatever someone typed into "Other:", becomes 'other'.
 */
const HEAR_ABOUT_WORDS: [HearAbout, string[]][] = [
  ['eaf', ['eaf']],
  ['tbg_event', ['showcase', 'consulting connect', 'event', 'fair', 'info session', 'workshop']],
  ['social_media', ['instagram', 'website', 'social', 'linkedin', 'tiktok', 'facebook']],
  ['friend', ['word of mouth', 'friend', 'referral', 'member', 'peer']],
  ['other', ['newsletter', 'career center', 'email list']],
]

/**
 * The enum values an answer names. A checkbox question answers with several,
 * which the Apps Script joins with ', ' — so split before matching, or "EAF,
 * Word of Mouth" would resolve to whichever phrase happened to be checked
 * first and the rest would be dropped.
 */
function parseHearAbout(answer: string | undefined): HearAbout[] {
  if (!answer) return []
  const found = new Set<HearAbout>()
  for (const part of answer.split(',')) {
    const norm = part.toLowerCase().trim()
    if (!norm) continue
    const hit = HEAR_ABOUT_WORDS.find(([, words]) => words.some((w) => norm.includes(w)))
    found.add(hit ? hit[0] : 'other')
  }
  return [...found]
}

const webhooksRouter = new Hono<AppContext>()

webhooksRouter.post('/google-form', async (c) => {
  // 1. Verify webhook secret
  const secret = c.req.header('x-webhook-secret') || new URL(c.req.url).searchParams.get('secret')
  if (!secret) {
    return c.json({ ok: false, error: 'Missing webhook secret' }, 401)
  }

  // Find active cycle and check secret
  const cycle = await findActiveCycle(c.env)
  if (!cycle) {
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
  //
  // Returns the matched question title alongside the value: the two fields this
  // endpoint cannot proceed without are located by keyword, so when one is
  // missed the admin needs to know which question the keywords did reach.
  const findEntry = (keywords: string[]): { key: string; value: string } | undefined => {
    for (const [key, val] of Object.entries(payload)) {
      if (key.toLowerCase().startsWith('file:')) continue
      const normKey = key.toLowerCase().trim()
      if (keywords.some((kw) => normKey.includes(kw))) {
        if (typeof val === 'string' && val.trim() !== '') return { key, value: val.trim() }
        if (typeof val === 'number') return { key, value: String(val) }
      }
    }
    return undefined
  }

  const findValue = (keywords: string[]): string | undefined => findEntry(keywords)?.value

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

  // Things the admin should know about that are not worth losing a submission
  // over. These ride back on the 200, where the Apps Script logs them to
  // Executions; a 4xx is reserved for what actually stops an application being
  // recorded (see the UID and email checks below).
  const warnings: string[] = []

  // Extract fields
  const emailEntry = findEntry(['email', 'e-mail'])
  const uidEntry = findEntry(['ucla id', 'uid', 'student id'])
  const email = emailEntry?.value.toLowerCase()
  const uclaUid = uidEntry?.value

  // Both of these are structural, not merely validated: ucla_uid is the upsert
  // conflict key (cycle_id, ucla_uid) and the key that links the row to an
  // account, and email is NOT NULL. Every other field falls back to a default,
  // so these two are the only ones that can reject a submission.
  //
  // The usual cause is a question worded in a way no keyword covers — 'Bruin ID'
  // matches none of the UID keywords — so the reply names what was missed and
  // lists the question titles the form actually sent. Titles only: the answers
  // beside them are the applicant's own data, and the caller (holding the
  // webhook secret) is the form's owner, who wrote those titles.
  if (!email || !uclaUid) {
    const missing = [!email ? 'email' : null, !uclaUid ? 'UCLA UID' : null].filter(Boolean)
    return c.json(
      {
        ok: false,
        error: `No form question matched ${missing.join(' or ')}. Check the question titles below against the ATS Google Form setup page.`,
        missing: missing,
        received_questions: Object.keys(payload),
      },
      400,
    )
  }

  if (!/^[0-9]{9}$/.test(uclaUid)) {
    // Name the question rather than echoing the answer — the value is a student
    // ID, and the admin needs to know which question supplied it, not what it
    // said. A UID keyword matching the wrong question is the likely cause.
    return c.json(
      {
        ok: false,
        error: `The question "${uidEntry?.key}" did not hold a 9-digit UCLA UID.`,
        question: uidEntry?.key,
      },
      400,
    )
  }

  const firstName = findValue(['first name', 'first']) || email.split('@')[0]
  const lastName = findValue(['last name', 'last', 'surname']) || 'Applicant'
  const middleName = findValue(['middle name', 'middle']) || null
  const phone = findValue(['phone', 'mobile', 'cell']) || null
  
  let gradYearStr = findValue(['grad year', 'graduation', 'class of'])
  const gradYearMatch = gradYearStr?.match(/[0-9]{4}/)
  const gradYear = gradYearMatch ? parseInt(gradYearMatch[0], 10) : cycle.year + 4

  // Standing: the form's own answer when it asked, otherwise derived from the
  // graduation year by the same helper the spreadsheet import uses.
  //
  // What stood here was a second, inline copy of that derivation counting from
  // the cycle's CALENDAR year rather than its academic year. It agreed with the
  // import for fall cycles and put every winter and spring applicant a year
  // ahead — the exact off-by-one deriveStanding's own comment records having
  // fixed once already, still live on the path that ingests every applicant.
  //
  // Standing is not cosmetic: sync_application_cohort_pool derives cohort and
  // then pool from it on every write, and pool is the bracket a candidate is
  // compared in for the rest of the cycle.
  const standingStr = findValue(['standing', 'year in school'])?.toLowerCase() || ''
  const stated = STANDING_WORDS.find(([, words]) => words.some((w) => standingStr.includes(w)))
  const standing: Standing = stated ? stated[0] : deriveStanding(gradYear, cycle)

  const majors = findValue(['major', 'field of study', 'course of study']) || 'Undeclared'
  const minor = findValue(['minor']) || null

  // GPA: matched by keyword the way the import matches its column, and held to
  // the same 0–4.30 the column's own CHECK allows.
  //
  // An answer that cannot be read is recorded as NULL — "not reported" — rather
  // than rejected or guessed at. All three have been tried:
  //
  //   Guessing came first: unreadable became 4.00 and missing became 3.50, so a
  //   mistyped "38" made that applicant the highest GPA in the pool and nothing
  //   anywhere said so.
  //
  //   Rejecting replaced it, and is right about the number — there is no honest
  //   placeholder — but wrong about the cost. It throws away the entire
  //   submission: resume, headshot, every essay answer, over one field. Two
  //   applicants were lost that way on 2026-09-26, one of whom had answered
  //   correctly ("na", to a question then titled "Overall College GPA", as an
  //   incoming freshman with no college record).
  //
  // NULL is the third option and only became available in 20260927000000. It
  // keeps the application, records no number the applicant did not give, and
  // shows as "not reported" wherever a GPA is displayed. The submission is
  // accepted and the reason travels back in `warnings`, which Apps Script logs
  // to Executions without failing the trigger.
  //
  // An absent GPA and a blank one are the same thing here: Forms omits an
  // unanswered question from the response entirely, so a question left blank
  // and a question that does not exist arrive identically. That rules out
  // rejecting on a missing question too — it would reject every blank answer.
  const gpaEntry = findEntry(['gpa', 'grade point'])
  let gpa: number | null = null
  if (!gpaEntry) {
    warnings.push(
      'No form question matched GPA, or the question was left blank. Recorded as not reported. ' +
        'If every submission says this, check the question titles against the ATS Google Form setup page.',
    )
  } else {
    const gpaMatch = gpaEntry.value.match(/[0-9]+(?:\.[0-9]+)?/)
    const parsed = gpaMatch ? parseFloat(gpaMatch[0]) : NaN
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 4.3) {
      gpa = parsed
    } else {
      // The answer is echoed here, unlike the UID's, because it is the only way
      // to tell a typo from a percentage from an honest "n/a" — and unlike a
      // student ID, a GPA tells the form's owner nothing they cannot already
      // read in their own response sheet.
      warnings.push(
        `The question "${gpaEntry.key}" did not hold a GPA between 0 and 4.30 ` +
          `(answer: "${gpaEntry.value}"). Recorded as not reported.`,
      )
    }
  }

  // An explicit answer wins, as it does on an import row carrying a gpa_type
  // column; otherwise it follows from standing and season. This lookup used to
  // be made and then thrown away — the derived value was assigned regardless.
  const gpaTypeStr = findValue(['gpa type'])?.toLowerCase() || ''
  const gpaType: GpaType = gpaTypeStr.includes('high school') || gpaTypeStr.includes('high_school')
    ? 'high_school'
    : gpaTypeStr.includes('college')
      ? 'college'
      : deriveGpaType(standing, cycle)
  
  // "How did you hear about us". Unlike every other field here this one is
  // omitted entirely when nothing matched, rather than sent empty: the upsert
  // updates a resubmission in place, and an empty array would erase a value an
  // admin had set by hand.
  const hearAbout = parseHearAbout(findValue(['hear about', 'how did you hear', 'find out about', 'referral source']))

  // Blind first — see the note on `consumed`.
  const nameBlockedDoc = findDocument(['blind', 'block', 'redact'])
  const resumeDoc = findDocument(['resume', 'cv'])
  const headshotDoc = findDocument(['headshot', 'photo', 'picture'])

  // Upsert application. A resubmission updates the row in place, so this
  // carries only what the form owns — never stage or status (see data/intake).
  let appId: string
  try {
    appId = await upsertFormApplication(c.env, cycle, {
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
      ...(hearAbout.length > 0 ? { hear_about: hearAbout } : {}),
    })
  } catch (err) {
    console.error('webhook:', err)
    return c.json({ ok: false, error: 'Failed to upsert application' }, 500)
  }

  // Documents (batched). Rows are written 'pending' carrying the final object
  // path and the Drive file to fetch; the doc-sync consumer lands the bytes in
  // the documents bucket and flips them to 'ready' (see driveDocumentRow).
  const documents = [
    { kind: 'resume', doc: resumeDoc },
    { kind: 'name_blocked_resume', doc: nameBlockedDoc },
    { kind: 'headshot', doc: headshotDoc },
  ] as const

  const docsToUpsert = []
  const toEnqueue: DocSyncMessage[] = []

  for (const { kind, doc } of documents) {
    if (!doc) continue

    // A file upload hands us the id directly; a pasted link has to be parsed.
    // Anything that is neither is not a document answer at all — ignore it.
    const isUrl = !!doc.url && /^https?:\/\//i.test(doc.url)
    if (!doc.fileId && !isUrl) continue

    const fileId = doc.fileId ?? driveFileIdFromUrl(doc.url)
    docsToUpsert.push(driveDocumentRow(appId, kind, fileId))
    if (fileId) toEnqueue.push({ application_id: appId, kind })
  }

  await upsertFormDocuments(c.env, docsToUpsert)

  // Best effort, deliberately. A documents row and its queue message cannot be
  // written in one transaction, so the row is the source of truth and the queue
  // is only the fast path — a failed send must not fail the webhook, or Apps
  // Script sees an error and the whole submission is lost. The reconcile sweep
  // re-enqueues anything left 'pending' — including everything skipped here
  // while the Drive secrets are unset, where every message would only fail.
  if (toEnqueue.length > 0 && c.env.DOC_SYNC && driveConfigured(c.env)) {
    try {
      await c.env.DOC_SYNC.sendBatch(toEnqueue.map((body) => ({ body })))
    } catch (err) {
      console.error('doc-sync: enqueue failed, rows left pending for the sweep', err)
    }
  }

  // Responses (batched): match each of the cycle's questions by key or prompt.
  const responsesToUpsert = []
  for (const q of await cycleQuestions(c.env, cycle.id)) {
    let ans = payload[q.key]
    if (!ans || typeof ans !== 'string' || ans.trim() === '') {
      ans = findValue([q.key.toLowerCase(), q.prompt.toLowerCase().substring(0, 15)])
    }
    if (ans && typeof ans === 'string' && ans.trim() !== '') {
      responsesToUpsert.push({ application_id: appId, question_id: q.id, answer: ans.trim() })
    }
  }
  await upsertFormResponses(c.env, responsesToUpsert)

  return c.json({
    ok: true,
    application_id: appId,
    email,
    ucla_uid: uclaUid,
    ...(warnings.length > 0 ? { warnings } : {}),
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
webhooksRouter.get('/drive-status', authMiddleware, actorMiddleware, async (c) => {
  requireAdmin(c.get('actor'))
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

/**
 * GET /api/webhooks/secret?cycle_id — the form's webhook secret (admin), for
 * the live cycle when cycle_id is omitted.
 */
webhooksRouter.get('/secret', authMiddleware, actorMiddleware, async (c) => {
  const [q, err] = readQuery(c, CycleOptionalQuerySchema)
  if (err) return err
  return c.json(await webhookConfig(c.env, c.get('actor'), q.cycle_id))
})

/** POST /api/webhooks/secret/rotate — replace a cycle's webhook secret (admin). */
webhooksRouter.post('/secret/rotate', authMiddleware, actorMiddleware, async (c) => {
  const [payload, err] = await readBody(c, CycleQuerySchema)
  if (err) return err
  return c.json(await rotateWebhookSecret(c.env, c.get('actor'), payload.cycle_id))
})

export default webhooksRouter
