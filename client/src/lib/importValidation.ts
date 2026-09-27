import type {
  ApplicationImportResult,
  ApplicationImportRow,
  ServerImportIssueCode,
} from '../api/applications'
import type { Standing } from '../types'
import type { ParsedCsv } from './csv'
import { toCsv } from './csv'

/**
 * The spreadsheet import's view of each row, from the dry run to the result.
 *
 * Pure, so the modal only renders: it validates the parsed sheet here, sends
 * the importable rows, then merges the server's per-row outcome back in. Every
 * row keeps its spreadsheet row number throughout, so "row 47" in the modal,
 * in the server's answer and in the downloaded CSV is the same row 47 the
 * admin sees in Sheets.
 */

/** Server codes, plus the two things only the browser can notice. */
export type ImportIssueCode = ServerImportIssueCode | 'standing_ignored' | 'gpa_defaulted'

export interface ImportIssue {
  code: ImportIssueCode
  message: string
  field?: string
  /** An error keeps the row out; a warning imports it, but not as written. */
  severity: 'error' | 'warning'
}

/**
 * Before import: new / overwrite / skip / invalid. After: the server's
 * created / updated / skipped, and failed for a row that never went in —
 * refused here (never sent) or refused by the server.
 */
export type ImportRowStatus =
  | 'new'
  | 'overwrite'
  | 'skip'
  | 'invalid'
  | 'created'
  | 'updated'
  | 'skipped'
  | 'failed'

export interface ImportRowView {
  /** The spreadsheet row, header = 1. */
  rowNumber: number
  status: ImportRowStatus
  issues: ImportIssue[]
  /** What will be (or was) sent. */
  payload: ApplicationImportRow
  /** The row exactly as the sheet had it, for the "download these rows" CSV. */
  source: Record<string, string>
}

export const ISSUE_LABELS: Record<ImportIssueCode, string> = {
  missing_field: 'Missing required field',
  bad_uid: 'Invalid UCLA UID',
  bad_email: 'Invalid email',
  bad_grad_year: 'Invalid graduation year',
  bad_gpa: 'Invalid GPA',
  bad_drive_link: 'Not a Google Drive link',
  duplicate_in_file: 'Duplicate in this file',
  already_in_cycle: 'Already in this cycle',
  invalid_value: 'Invalid value',
  standing_ignored: 'Standing not recognised',
  gpa_defaulted: 'No GPA, defaulted to 4.0',
}

export const STATUS_LABELS: Record<ImportRowStatus, string> = {
  new: 'New',
  overwrite: 'Overwrite',
  skip: 'Skip',
  invalid: 'Invalid',
  created: 'Created',
  updated: 'Updated',
  skipped: 'Skipped',
  failed: 'Failed',
}

const STANDINGS: Standing[] = ['freshman', 'sophomore', 'junior', 'senior']

export function isValidDriveUrl(url?: string): boolean {
  if (!url) return false
  return /^https?:\/\/(drive|docs)\.google\.com\//i.test(url.trim())
}

export interface ValidateImportInput {
  parsed: Pick<ParsedCsv, 'rows' | 'rowNumbers'>
  /** Field key → sheet header. */
  columnMapping: Record<string, string>
  /** Question id → sheet header. */
  questionMapping: Record<string, string>
  existing: { ucla_uid?: string | null; email: string }[]
  overwrite: boolean
}

/** The dry run: every sheet row, with what would happen to it and why. */
export function validateImportRows({
  parsed,
  columnMapping,
  questionMapping,
  existing,
  overwrite,
}: ValidateImportInput): ImportRowView[] {
  const existingUids = new Set(existing.map((a) => a.ucla_uid).filter(Boolean))
  const existingEmails = new Set(existing.map((a) => a.email.toLowerCase()))
  const seenUids = new Set<string>()
  const seenEmails = new Set<string>()

  return parsed.rows.map((csvRow, idx) => {
    const cell = (key: string) => (columnMapping[key] ? (csvRow[columnMapping[key]] || '').trim() : '')
    const issues: ImportIssue[] = []
    const error = (code: ImportIssueCode, field: string, message: string) =>
      issues.push({ code, field, message, severity: 'error' })
    const warn = (code: ImportIssueCode, field: string, message: string) =>
      issues.push({ code, field, message, severity: 'warning' })

    const uid = cell('ucla_uid')
    const firstName = cell('first_name')
    const lastName = cell('last_name')
    const email = cell('email').toLowerCase()
    const rawGradYear = cell('grad_year')
    const gradYear = parseInt(rawGradYear, 10)
    const majors = cell('majors')
    const rawGpa = cell('gpa')
    const parsedGpa = rawGpa ? parseFloat(rawGpa) : 4.0
    const rawStanding = cell('standing').toLowerCase()
    const standing = STANDINGS.find((s) => s === rawStanding)
    const resumeUrl = cell('resume_url')
    const blindUrl = cell('name_blocked_resume_url')
    const headshotUrl = cell('headshot_url')

    // A blank UID is allowed (a historical import); a malformed one never is.
    if (uid && !/^[0-9]{9}$/.test(uid)) error('bad_uid', 'ucla_uid', 'UCLA UID must be exactly 9 digits')
    if (!firstName) error('missing_field', 'first_name', 'Missing first name')
    if (!lastName) error('missing_field', 'last_name', 'Missing last name')
    if (!email) error('missing_field', 'email', 'Missing email address')
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) error('bad_email', 'email', 'Invalid email format')
    if (isNaN(gradYear) || gradYear < 2000 || gradYear > 2100) {
      error('bad_grad_year', 'grad_year', rawGradYear ? `Invalid graduation year "${rawGradYear}"` : 'Missing graduation year')
    }
    if (!majors) error('missing_field', 'majors', 'Missing major')
    if (rawGpa && (isNaN(parsedGpa) || parsedGpa < 0 || parsedGpa > 4.0)) {
      error('bad_gpa', 'gpa', 'GPA must be between 0.00 and 4.00')
    } else if (!rawGpa) {
      // Unmapped is the likelier case — an older sheet with no GPA column — and
      // it defaults every row, so it warns on every row rather than on none.
      warn(
        'gpa_defaulted',
        'gpa',
        columnMapping.gpa ? 'GPA is blank; it will import as 4.0' : 'No GPA column is mapped; it will import as 4.0',
      )
    }
    if (rawStanding && !standing) {
      warn('standing_ignored', 'standing', `Standing "${cell('standing')}" not recognised; it will be derived from graduation year`)
    }

    if (!resumeUrl) error('missing_field', 'resume_url', 'Resume link is required')
    else if (!isValidDriveUrl(resumeUrl)) error('bad_drive_link', 'resume_url', 'Resume must be a Google Drive link')
    if (!blindUrl) error('missing_field', 'name_blocked_resume_url', 'Name-blocked resume link is required')
    else if (!isValidDriveUrl(blindUrl)) error('bad_drive_link', 'name_blocked_resume_url', 'Name-blocked resume must be a Google Drive link')
    if (headshotUrl && !isValidDriveUrl(headshotUrl)) error('bad_drive_link', 'headshot_url', 'Headshot is not a valid Google Drive link')

    // The first occurrence that can import claims the UID and email; each later
    // one is the duplicate. A row with an error never imports, so it claims
    // nothing — otherwise a corrected copy further down the sheet would be
    // refused as its duplicate, and the applicant would not import at all. The
    // server dedupes the same way: only over rows that passed validation.
    if (uid && seenUids.has(uid)) error('duplicate_in_file', 'ucla_uid', 'Duplicate UID in this spreadsheet')
    if (email && seenEmails.has(email)) error('duplicate_in_file', 'email', 'Duplicate email in this spreadsheet')
    if (!issues.some((i) => i.severity === 'error')) {
      if (uid) seenUids.add(uid)
      if (email) seenEmails.add(email)
    }

    const responses: Record<string, string> = {}
    for (const [questionId, header] of Object.entries(questionMapping)) {
      if (header && csvRow[header]) responses[questionId] = csvRow[header]
    }

    let status: ImportRowStatus = 'new'
    if (issues.some((i) => i.severity === 'error')) {
      status = 'invalid'
    } else if ((uid && existingUids.has(uid)) || existingEmails.has(email)) {
      status = overwrite ? 'overwrite' : 'skip'
      if (!overwrite) warn('already_in_cycle', uid ? 'ucla_uid' : 'email', 'Already in this cycle; turn on overwrite to update it')
    }

    const rowNumber = parsed.rowNumbers[idx] ?? idx + 2
    return {
      rowNumber,
      status,
      issues,
      source: csvRow,
      payload: {
        ucla_uid: uid,
        first_name: firstName,
        middle_name: cell('middle_name') || null,
        last_name: lastName,
        email,
        phone: cell('phone') || null,
        grad_year: isNaN(gradYear) ? 0 : gradYear,
        standing: standing ?? null,
        majors,
        minor: cell('minor') || null,
        gpa: isNaN(parsedGpa) ? 4.0 : parsedGpa,
        resume_url: resumeUrl,
        name_blocked_resume_url: blindUrl,
        headshot_url: headshotUrl || null,
        responses: Object.keys(responses).length > 0 ? responses : undefined,
        source_row: rowNumber,
      },
    }
  })
}

/** The rows the dry run would send. */
export function importableRows(rows: ImportRowView[]): ApplicationImportRow[] {
  return rows.filter((r) => r.status === 'new' || r.status === 'overwrite').map((r) => r.payload)
}

/**
 * The dry run with the server's answer folded in. Rows never sent keep the
 * browser's reasons; rows sent take the server's status and add its reasons.
 */
export function mergeImportResult(rows: ImportRowView[], result: ApplicationImportResult): ImportRowView[] {
  const byRow = new Map(result.rows.map((o) => [o.row, o]))
  return rows.map((r) => {
    if (r.status === 'invalid') return { ...r, status: 'failed' }
    if (r.status === 'skip') return { ...r, status: 'skipped' }
    const outcome = byRow.get(r.rowNumber)
    if (!outcome) return r
    const status: ImportRowStatus = outcome.status === 'rejected' ? 'failed' : outcome.status
    const severity = outcome.status === 'rejected' ? 'error' : 'warning'
    return {
      ...r,
      status,
      issues: [...r.issues, ...outcome.issues.map((i) => ({ ...i, severity }) as ImportIssue)],
    }
  })
}

export interface ImportRowFilter {
  /** Empty = every status. */
  statuses: Set<ImportRowStatus>
  /** Empty = no reason filter. */
  codes: Set<ImportIssueCode>
  /** Free text: name, email, UID or row number. */
  query: string
}

export const EMPTY_FILTER: ImportRowFilter = { statuses: new Set(), codes: new Set(), query: '' }

/**
 * The rows the table shows for `filter`, in sheet order.
 *
 * Each dimension is ANDed with the others; within one, any match counts. Two
 * reason chips mean "rows with either problem" — the admin is gathering rows to
 * fix, and "both" would mostly come back empty. A reason matches whatever its
 * severity, so a warning chip finds rows that imported but not as written.
 * A query of digits alone means a sheet row (exactly) or a UID being typed (from
 * its start) — "4" is row 4, not every UID with a 4 somewhere in it.
 */
export function filterImportRows(rows: ImportRowView[], filter: ImportRowFilter): ImportRowView[] {
  const query = filter.query.trim().toLowerCase()
  const digitsOnly = /^\d+$/.test(query)

  return rows.filter((r) => {
    if (filter.statuses.size > 0 && !filter.statuses.has(r.status)) return false
    if (filter.codes.size > 0 && !r.issues.some((i) => filter.codes.has(i.code))) return false
    if (!query) return true
    if (digitsOnly) return r.rowNumber === Number(query) || (r.payload.ucla_uid ?? '').startsWith(query)
    const { first_name, middle_name, last_name, email, ucla_uid } = r.payload
    return [`${first_name} ${middle_name ?? ''} ${last_name}`, `${first_name} ${last_name}`, email, ucla_uid ?? '']
      .some((text) => text.toLowerCase().includes(query))
  })
}

/** How many rows carry each issue code, for the reason chips. Most common first. */
export function issueCounts(rows: ImportRowView[]): [ImportIssueCode, number][] {
  const counts = new Map<ImportIssueCode, number>()
  for (const r of rows) {
    // A row with two missing fields is one row missing fields, not two.
    for (const code of new Set(r.issues.map((i) => i.code))) {
      counts.set(code, (counts.get(code) ?? 0) + 1)
    }
  }
  return [...counts].sort((a, b) => b[1] - a[1])
}

/**
 * The given rows as a CSV the admin can fix and re-import: the sheet's own
 * columns, untouched and in order, then where each came from and why it needs
 * attention. The extra columns sit at the end and match no import field, so
 * the fixed file maps exactly as the original did.
 */
export function rowsToCsv(headers: string[], rows: ImportRowView[]): string {
  return toCsv([
    [...headers, 'Sheet row', 'Import status', 'Import issues'],
    ...rows.map((r) => [
      ...headers.map((h) => r.source[h] ?? ''),
      String(r.rowNumber),
      STATUS_LABELS[r.status],
      r.issues.map((i) => i.message).join('; '),
    ]),
  ])
}
