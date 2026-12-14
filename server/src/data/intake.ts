import type { z } from 'zod'
import type {
  ApplicationImportRequest,
  ApplicationImportResult,
  ApplicationImportRow,
  Bindings,
  DocSyncMessage,
  DocumentKind,
  GpaType,
  HearAbout,
  ImportIssue,
  ImportRowOutcome,
  Standing,
} from '../types'
import { ApplicationImportRowSchema } from '../types'
import type { Actor } from '../authz/actor'
import { notFound } from '../authz/errors'
import { requireAdmin } from '../authz/policies'
import { driveFileIdFromUrl } from '../lib/drive'
import { serviceClient } from './client'
import { autoRejectByCohort } from './autoReject'

/**
 * Applications that arrive from outside the portal: the admin's spreadsheet
 * import and the Google Form webhook. Neither runs as the applicant, so both
 * write with the service key; the import is authorized by the admin actor, the
 * webhook by the cycle's secret (see routes/webhooks.ts).
 *
 * Neither ever sends stage or status. Under the service key the stage trigger
 * passes every write, so sending them on a resubmission or an overwrite would
 * quietly reset an advanced or rejected candidate to application/in_progress;
 * new rows take the column defaults instead.
 */

// ---------------------------------------------------------------------------
// Documents imported from Google Drive
// ---------------------------------------------------------------------------

/**
 * The documents row for a file still to be fetched from Drive.
 *
 * Written 'pending' with the FINAL bucket path, so documents_bucket_read's join
 * to storage.objects.name is correct the moment the doc-sync consumer lands the
 * bytes. The filename is deterministic and information-free: the applicant's
 * own filename would carry the very name the blind resume exists to hide.
 * A value that yields no Drive file id is recorded 'failed' with a reason
 * rather than dropped, so the admin can see what to fix.
 */
export function driveDocumentRow(
  applicationId: string,
  kind: DocumentKind,
  fileId: string | null,
) {
  const ext = kind === 'headshot' ? 'jpg' : 'pdf'
  return {
    application_id: applicationId,
    kind,
    storage_path: `${applicationId}/${kind}.${ext}`,
    filename: `${kind}.${ext}`,
    // The consumer corrects this from Drive's own Content-Type — a headshot may
    // well arrive as a PNG. The path extension stays as written because the
    // storage policy joins on the exact object name.
    content_type: kind === 'headshot' ? 'image/jpeg' : 'application/pdf',
    byte_size: null,
    source_file_id: fileId,
    sync_status: fileId ? 'pending' : 'failed',
    sync_attempts: 0,
    sync_error: fileId ? null : 'not a Google Drive link, cannot be imported',
  }
}

// ---------------------------------------------------------------------------
// Spreadsheet import (admin)
// ---------------------------------------------------------------------------

/** The spreadsheet row a raw row claims, before it has been validated. */
function claimedSourceRow(raw: unknown): number | undefined {
  const n = (raw as { source_row?: unknown } | null)?.source_row
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : undefined
}

/** A zod refusal of one row, as issues the import modal can group and filter. */
export function rowIssues(error: z.ZodError): ImportIssue[] {
  return error.issues.map((issue) => {
    const field = typeof issue.path[0] === 'string' ? issue.path[0] : undefined
    const code: ImportIssue['code'] =
      field === 'ucla_uid' ? 'bad_uid'
      : field === 'email' ? 'bad_email'
      : field === 'grad_year' ? 'bad_grad_year'
      : field === 'gpa' ? 'bad_gpa'
      : issue.code === 'too_small' || issue.code === 'invalid_type' ? 'missing_field'
      : 'invalid_value'
    return { code, field, message: field ? `${field}: ${issue.message}` : issue.message }
  })
}

/**
 * The standing a row with none is imported under, from its graduation year.
 *
 * Standing is how many academic years the student has finished, so it depends
 * on which academic year the cycle falls in, not just its calendar year. A fall
 * cycle opens the academic year that ends the next June; winter and spring sit
 * in the one ending that June. The graduating class — this year's seniors — is
 * therefore `year + 1` for fall and `year` otherwise.
 *
 * Counting from the calendar year for every season put each winter and spring
 * applicant a year ahead: a Winter 2026 import made the class of 2029, who
 * started that fall, sophomores, and so moved every freshman into Sophomore+.
 */
export function deriveStanding(
  gradYear: number,
  cycle: { season: string; year: number | null },
): Standing {
  const cycleYear = cycle.year || new Date().getFullYear()
  const graduatingClass = cycle.season === 'fall' ? cycleYear + 1 : cycleYear
  const yearsLeft = gradYear - graduatingClass
  return yearsLeft <= 0 ? 'senior' : yearsLeft === 1 ? 'junior' : yearsLeft === 2 ? 'sophomore' : 'freshman'
}

/**
 * The kind of GPA an applicant who was not asked which kind they reported must
 * have given.
 *
 * A freshman applying in a fall cycle is weeks into their first quarter and has
 * no college record yet, so the number they gave is a high school GPA; everyone
 * else has a college one to report. Note this reads the applicant's *standing*,
 * so it is only as right as `deriveStanding` was — a standing off by a year
 * mislabels the GPA too.
 *
 * Shared with the Google Form webhook, which has to answer the same question
 * from the same two inputs.
 */
export function deriveGpaType(standing: Standing, cycle: { season: string }): GpaType {
  return standing === 'freshman' && cycle.season === 'fall' ? 'high_school' : 'college'
}

/**
 * Import spreadsheet rows into a cycle (admin only).
 *
 * Returns the summary the import modal shows and the documents to hand to the
 * DOC_SYNC queue; the route sends those, because a queue is not the database.
 */
export async function importApplications(
  env: Bindings,
  actor: Actor,
  payload: ApplicationImportRequest,
): Promise<{ result: ApplicationImportResult; toEnqueue: DocSyncMessage[] }> {
  requireAdmin(actor)
  const { cycle_id, overwrite } = payload
  const db = serviceClient(env)

  // Each row stands or falls alone. A row the schema refuses is reported
  // against its spreadsheet row and the rest carry on.
  const outcomes: ImportRowOutcome[] = []
  const createdIds: string[] = []
  const rows: { row: ApplicationImportRow; outcome: ImportRowOutcome }[] = []
  payload.rows.forEach((raw, i) => {
    const parsed = ApplicationImportRowSchema.safeParse(raw)
    const r = raw as { ucla_uid?: unknown; email?: unknown } | null
    const outcome: ImportRowOutcome = {
      row: (parsed.success ? parsed.data.source_row : claimedSourceRow(raw)) ?? i + 1,
      status: 'rejected',
      ucla_uid: parsed.success ? parsed.data.ucla_uid : typeof r?.ucla_uid === 'string' ? r.ucla_uid : undefined,
      email: parsed.success ? parsed.data.email : typeof r?.email === 'string' ? r.email : undefined,
      issues: parsed.success ? [] : rowIssues(parsed.error),
    }
    outcomes.push(outcome)
    if (parsed.success) rows.push({ row: parsed.data, outcome })
  })

  // 1. The cycle. `season` — this used to select a `term` column cycles has
  //    never had, so PostgREST refused and every import answered 404.
  const { data: cycle, error: cycleErr } = await db
    .from('cycles')
    .select('id, season, year')
    .eq('id', cycle_id)
    .maybeSingle()
  if (cycleErr) throw new Error(`cycle lookup failed: ${cycleErr.message}`)
  if (!cycle) throw notFound('Cycle not found')

  // 2. Existing applications in the cycle, to detect duplicates.
  const { data: existingApps, error: existingErr } = await db
    .from('applications')
    .select('id, ucla_uid, email, applicant_id')
    .eq('cycle_id', cycle_id)
  if (existingErr) throw new Error(`existing applications lookup failed: ${existingErr.message}`)

  const existingByUid = new Map<string, string>()
  const existingByEmail = new Map<string, string>()
  const existingApplicant = new Map<string, string | null>()
  for (const app of existingApps || []) {
    if (app.ucla_uid) existingByUid.set(app.ucla_uid, app.id)
    if (app.email) existingByEmail.set(app.email.toLowerCase(), app.id)
    existingApplicant.set(app.id, app.applicant_id ?? null)
  }

  // 3. Accounts to link. Two `in` filters rather than one hand-built `or`
  //    string: supabase-js quotes each value, so an address can't break the
  //    filter syntax.
  const allUids = [...new Set(rows.map(({ row }) => row.ucla_uid).filter((u): u is string => !!u))]
  const allEmails = [...new Set(rows.map(({ row }) => row.email.toLowerCase()).filter(Boolean))]
  const [byUid, byEmail] = await Promise.all([
    allUids.length ? db.from('users').select('id, ucla_uid, email').in('ucla_uid', allUids) : null,
    allEmails.length ? db.from('users').select('id, ucla_uid, email').in('email', allEmails) : null,
  ])
  const userByUid = new Map<string, string>()
  const userByEmail = new Map<string, string>()
  for (const u of [...(byUid?.data ?? []), ...(byEmail?.data ?? [])]) {
    if (u.ucla_uid) userByUid.set(u.ucla_uid, u.id)
    if (u.email) userByEmail.set(u.email.toLowerCase(), u.id)
  }

  const toEnqueue: DocSyncMessage[] = []

  const applicationsToUpsert: Record<string, unknown>[] = []
  const docsToUpsert: ReturnType<typeof driveDocumentRow>[] = []
  const responsesToUpsert: { application_id: string; question_id: string; answer: string }[] = []
  const eventsToInsert: Record<string, unknown>[] = []

  const seenUid = new Set<string>()
  const seenEmail = new Set<string>()

  rows.forEach(({ row, outcome }) => {
    const email = row.email.toLowerCase()
    const skip = (issue: ImportIssue) => {
      outcome.status = 'skipped'
      outcome.issues.push(issue)
    }

    // Guarded on a present UID throughout. Rows may legitimately carry none
    // (see ApplicationImportRowSchema), and an unguarded Set would treat the
    // second such row as a duplicate of the first and skip every one after it —
    // a whole cohort dropped under a message saying they were duplicates.
    const uid = row.ucla_uid || null

    if (uid && seenUid.has(uid)) {
      skip({ code: 'duplicate_in_file', field: 'ucla_uid', message: 'Duplicate UCLA UID within spreadsheet batch' })
      return
    }
    if (seenEmail.has(email)) {
      skip({ code: 'duplicate_in_file', field: 'email', message: 'Duplicate email within spreadsheet batch' })
      return
    }
    if (uid) seenUid.add(uid)
    seenEmail.add(email)

    // Without a UID, email is the only identity this row has; it still dedupes
    // against the cycle and still links an account, just by the weaker key.
    const existingId = (uid ? existingByUid.get(uid) : undefined) || existingByEmail.get(email)
    if (existingId && !overwrite) {
      skip({ code: 'already_in_cycle', message: 'Already in this cycle; turn on overwrite to update it' })
      return
    }

    const standing = row.standing || deriveStanding(row.grad_year, cycle)
    const gpaType = row.gpa_type || deriveGpaType(standing, cycle)

    // Pre-generated so children can be linked in one bulk write per table.
    const appId = existingId ?? crypto.randomUUID()
    // A bulk upsert sends the same columns for every row, so an unmatched row
    // would write applicant_id = null. Fall back to the existing link so an
    // overwrite never detaches an account from its application.
    const applicantId =
      (uid ? userByUid.get(uid) : undefined) ||
      userByEmail.get(email) ||
      (existingId ? existingApplicant.get(appId) ?? null : null)

    applicationsToUpsert.push({
      id: appId,
      cycle_id,
      applicant_id: applicantId,
      first_name: row.first_name,
      middle_name: row.middle_name || null,
      last_name: row.last_name,
      email,
      phone: row.phone || null,
      ucla_uid: uid,
      grad_year: row.grad_year,
      standing,
      majors: row.majors,
      minor: row.minor || null,
      gpa: row.gpa,
      gpa_type: gpaType,
      submitted_at: new Date().toISOString(),
    })
    outcome.status = existingId ? 'updated' : 'created'
    if (!existingId) createdIds.push(appId)

    const links: [DocumentKind, string | null | undefined][] = [
      ['resume', row.resume_url],
      ['name_blocked_resume', row.name_blocked_resume_url],
      ['headshot', row.headshot_url],
    ]
    for (const [kind, url] of links) {
      if (!url) continue
      const fileId = driveFileIdFromUrl(url)
      docsToUpsert.push(driveDocumentRow(appId, kind, fileId))
      if (fileId) toEnqueue.push({ application_id: appId, kind })
    }

    for (const [questionId, answer] of Object.entries(row.responses ?? {})) {
      if (typeof answer === 'string' && answer.trim()) {
        responsesToUpsert.push({ application_id: appId, question_id: questionId, answer: answer.trim() })
      }
    }

    // Only a new row enters a stage; an overwrite changes the form fields and
    // leaves stage/status untouched, so it records none.
    eventsToInsert.push({
      application_id: appId,
      actor_id: actor.id,
      to_stage: existingId ? null : 'application',
      to_status: existingId ? null : 'in_progress',
      note: existingId ? 'Updated via CSV import' : 'Imported via CSV',
    })
  })

  if (applicationsToUpsert.length > 0) {
    const { error } = await db.from('applications').upsert(applicationsToUpsert, { onConflict: 'id' })
    if (error) throw new Error(`bulk applications upsert failed: ${error.message}`)
  }

  // The applications are in; a failure below leaves documents/answers missing
  // on some rows, which a re-run with overwrite repairs. Log rather than fail
  // so the admin still sees what was created.
  if (docsToUpsert.length > 0) {
    const { error } = await db.from('documents').upsert(docsToUpsert, { onConflict: 'application_id,kind' })
    if (error) console.error('import: bulk documents upsert failed:', error.message)
  }
  if (responsesToUpsert.length > 0) {
    const { error } = await db
      .from('application_responses')
      .upsert(responsesToUpsert, { onConflict: 'application_id,question_id' })
    if (error) console.error('import: bulk responses upsert failed:', error.message)
  }
  if (eventsToInsert.length > 0) {
    const { error } = await db.from('application_events').insert(eventsToInsert)
    if (error) console.error('import: bulk events insert failed:', error.message)
  }

  // #171: new juniors and seniors are rejected on the way in, after their
  // "Imported via CSV" event so the history reads in order. Overwrites never.
  const autoRejected = await autoRejectByCohort(env, createdIds)

  const count = (status: ImportRowOutcome['status']) => outcomes.filter((o) => o.status === status).length
  const errors = outcomes.flatMap((o) =>
    o.issues.map((issue) => ({
      row: o.row,
      ucla_uid: o.ucla_uid ?? undefined,
      email: o.email,
      message: issue.message,
    })),
  )
  return {
    result: {
      ok: errors.length === 0,
      total: outcomes.length,
      created: count('created'),
      updated: count('updated'),
      skipped: count('skipped'),
      rejected: count('rejected'),
      auto_rejected: autoRejected,
      enqueued_documents: toEnqueue.length,
      rows: outcomes,
      errors,
    },
    toEnqueue,
  }
}

// ---------------------------------------------------------------------------
// Google Form webhook (authorized by the cycle's secret, not an actor)
// ---------------------------------------------------------------------------

export interface WebhookCycle {
  id: string
  name: string
  webhook_secret: string
  season: string
  year: number
}

/** The live cycle the form feeds, secret included so the route can check it. */
export async function findActiveCycle(env: Bindings): Promise<WebhookCycle | null> {
  const { data, error } = await serviceClient(env)
    .from('cycles')
    .select('id, name, webhook_secret, season, year')
    .eq('is_active', true)
    .maybeSingle()
  if (error) throw new Error(`active cycle lookup failed: ${error.message}`)
  return data as WebhookCycle | null
}

export interface FormApplication {
  first_name: string
  middle_name: string | null
  last_name: string
  email: string
  phone: string | null
  ucla_uid: string
  grad_year: number
  standing: string
  majors: string
  minor: string | null
  /** Null when the applicant reported no readable GPA. Never 0 — see the note in routes/webhooks. */
  gpa: number | null
  gpa_type: string
  /** Omitted when no question matched, so a resubmission cannot erase one. */
  hear_about?: HearAbout[]
}

/**
 * Record a form submission in `cycle`, linking the account with the same UCLA
 * UID if one exists, and return the application id. A resubmission updates the
 * same row (unique on cycle_id, ucla_uid). applicant_id is sent only when an
 * account matched, so a resubmission never unlinks one.
 */
export async function upsertFormApplication(
  env: Bindings,
  cycle: WebhookCycle,
  form: FormApplication,
): Promise<string> {
  const db = serviceClient(env)
  const { data: account } = await db.from('users').select('id').eq('ucla_uid', form.ucla_uid).maybeSingle()
  // Whether this is a first submission. Only a new application can be
  // auto-rejected (#171); a resubmission updates a row the room may already
  // have reset.
  const { data: prior, error: priorErr } = await db
    .from('applications')
    .select('id')
    .eq('cycle_id', cycle.id)
    .eq('ucla_uid', form.ucla_uid)
    .maybeSingle()
  if (priorErr) throw new Error(`form application lookup failed: ${priorErr.message}`)

  const { data, error } = await db
    .from('applications')
    .upsert(
      {
        cycle_id: cycle.id,
        ...(account?.id ? { applicant_id: account.id } : {}),
        ...form,
        submitted_at: new Date().toISOString(),
      },
      { onConflict: 'cycle_id,ucla_uid' },
    )
    .select('id')
    .single()
  if (error || !data) throw new Error(`form application upsert failed: ${error?.message ?? 'no row'}`)
  if (!prior) await autoRejectByCohort(env, [data.id as string])
  return data.id as string
}

/** Record the submission's Drive documents. Best effort, as before. */
export async function upsertFormDocuments(env: Bindings, rows: ReturnType<typeof driveDocumentRow>[]) {
  if (rows.length === 0) return
  const { error } = await serviceClient(env).from('documents').upsert(rows, { onConflict: 'application_id,kind' })
  if (error) console.error('webhook: documents upsert failed:', error.message)
}

export interface FormQuestion {
  id: string
  key: string
  prompt: string
}

export async function cycleQuestions(env: Bindings, cycleId: string): Promise<FormQuestion[]> {
  const { data, error } = await serviceClient(env).from('questions').select('id, key, prompt').eq('cycle_id', cycleId)
  if (error) console.error('webhook: questions lookup failed:', error.message)
  return (data ?? []) as FormQuestion[]
}

/**
 * Record the submission's written answers. `answer` is jsonb (migration 043);
 * a written answer is stored as a JSON string, and the compute_word_count
 * trigger derives word_count. Best effort, as before.
 */
export async function upsertFormResponses(
  env: Bindings,
  rows: { application_id: string; question_id: string; answer: string }[],
) {
  if (rows.length === 0) return
  const { error } = await serviceClient(env)
    .from('application_responses')
    .upsert(rows, { onConflict: 'application_id,question_id' })
  if (error) console.error('webhook: responses upsert failed:', error.message)
}

/**
 * The applications already in a cycle, by UCLA UID and email, so the import
 * modal can flag duplicates before sending (admin only).
 */
export async function existingForImport(env: Bindings, actor: Actor, cycleId: string) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env)
    .from('applications')
    .select('id, ucla_uid, email')
    .eq('cycle_id', cycleId)
  if (error) throw new Error(`existing applications read failed: ${error.message}`)
  return data ?? []
}
