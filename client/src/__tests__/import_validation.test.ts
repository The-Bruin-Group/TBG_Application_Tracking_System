import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parseCsv } from '../lib/csv.ts'
import {
  EMPTY_FILTER,
  filterImportRows,
  importableRows,
  issueCounts,
  mergeImportResult,
  rowsToCsv,
  validateImportRows,
} from '../lib/importValidation.ts'
import type { ApplicationImportResult } from '../api/applications.ts'

const HEADERS = 'UID,First,Last,Email,Grad Year,Major,GPA,Standing,Resume,Blind'
const DRIVE = 'https://drive.google.com/file/d/abc/view'
const good = (uid: string, email: string) => `${uid},Jo,Bruin,${email},2028,Econ,3.9,junior,${DRIVE},${DRIVE}`

const MAPPING = {
  ucla_uid: 'UID',
  first_name: 'First',
  last_name: 'Last',
  email: 'Email',
  grad_year: 'Grad Year',
  majors: 'Major',
  gpa: 'GPA',
  standing: 'Standing',
  resume_url: 'Resume',
  name_blocked_resume_url: 'Blind',
}

function validate(
  csv: string,
  opts: {
    existing?: { ucla_uid?: string; email: string }[]
    overwrite?: boolean
    columnMapping?: Record<string, string>
  } = {},
) {
  return validateImportRows({
    parsed: parseCsv(csv),
    columnMapping: opts.columnMapping ?? MAPPING,
    questionMapping: {},
    existing: opts.existing ?? [],
    overwrite: opts.overwrite ?? false,
  })
}

describe('parseCsv row numbers', () => {
  it('numbers rows as the spreadsheet does, counting blank rows it drops', () => {
    const res = parseCsv(`a,b\n1,2\n\n,\n3,4\n"multi\nline",5`)
    assert.equal(res.rows.length, 3)
    assert.deepEqual(res.rowNumbers, [2, 5, 6])
  })

  it('counts from the header even after leading blank lines', () => {
    assert.deepEqual(parseCsv(`\n\na,b\n1,2`).rowNumbers, [2])
  })
})

describe('validateImportRows', () => {
  it('gives every row its sheet row number and sends it as source_row', () => {
    const rows = validate(`${HEADERS}\n${good('111111111', 'a@ucla.edu')}\n\n${good('222222222', 'b@ucla.edu')}`)
    assert.deepEqual(rows.map((r) => r.rowNumber), [2, 4])
    assert.deepEqual(importableRows(rows).map((r) => r.source_row), [2, 4])
  })

  it('codes each reason, and a row with an error is invalid', () => {
    const [row] = validate(`${HEADERS}\n12345,,Bruin,not-email,20x8,Econ,3.9,junior,https://dropbox.com/x,${DRIVE}`)
    assert.equal(row.status, 'invalid')
    assert.deepEqual(
      row.issues.map((i) => i.code),
      ['bad_uid', 'missing_field', 'bad_email', 'bad_grad_year', 'bad_drive_link'],
    )
    assert.equal(importableRows([row]).length, 0)
  })

  it('warns, without blocking, about values it would otherwise change silently', () => {
    const [row] = validate(`${HEADERS}\n111111111,Jo,Bruin,a@ucla.edu,2028,Econ,,Sophmore,${DRIVE},${DRIVE}`)
    assert.equal(row.status, 'new')
    assert.deepEqual(row.issues.map((i) => [i.code, i.severity]), [
      ['gpa_defaulted', 'warning'],
      ['standing_ignored', 'warning'],
    ])
    assert.equal(row.payload.standing, null)
  })

  it('warns on every row when no GPA column is mapped, since every row defaults', () => {
    // An older sheet with no GPA column: the likeliest way to import a whole
    // cohort at 4.0 without noticing.
    const { gpa: _unmapped, ...withoutGpa } = MAPPING
    const rows = validate(`${HEADERS}\n${good('111111111', 'a@ucla.edu')}\n${good('222222222', 'b@ucla.edu')}`, {
      columnMapping: withoutGpa,
    })
    assert.deepEqual(rows.map((r) => r.status), ['new', 'new'], 'a warning, never a block')
    for (const row of rows) {
      const gpa = row.issues.find((i) => i.code === 'gpa_defaulted')
      assert.ok(gpa, `row ${row.rowNumber} should warn`)
      assert.equal(gpa.severity, 'warning')
      assert.match(gpa.message, /No GPA column/)
      assert.equal(row.payload.gpa, 4.0)
    }
  })

  it('lets a corrected copy import when the first occurrence is invalid', () => {
    // Row 2 is missing its major; row 3 is the admin's fixed copy of it. The
    // invalid row never imports, so it must not claim the email or UID.
    const broken = `111111111,Jo,Bruin,a@ucla.edu,2028,,3.9,junior,${DRIVE},${DRIVE}`
    const rows = validate(`${HEADERS}\n${broken}\n${good('111111111', 'a@ucla.edu')}`)
    assert.deepEqual(rows.map((r) => r.status), ['invalid', 'new'])
    assert.equal(rows[1].issues.some((i) => i.code === 'duplicate_in_file'), false)
    assert.deepEqual(importableRows(rows).map((r) => r.source_row), [3])
  })

  it('still flags a duplicate of a row that can import', () => {
    const rows = validate(
      `${HEADERS}\n${good('111111111', 'a@ucla.edu')}\n${good('111111111', 'a@ucla.edu')}\n${good('111111111', 'a@ucla.edu')}`,
    )
    assert.deepEqual(rows.map((r) => r.status), ['new', 'invalid', 'invalid'])
  })

  it('flags the later duplicate, not the first', () => {
    const rows = validate(`${HEADERS}\n${good('111111111', 'a@ucla.edu')}\n${good('111111111', 'b@ucla.edu')}`)
    assert.deepEqual(rows.map((r) => r.status), ['new', 'invalid'])
    assert.equal(rows[1].issues[0].code, 'duplicate_in_file')
  })

  it('says why an existing applicant is skipped', () => {
    const [row] = validate(`${HEADERS}\n${good('111111111', 'a@ucla.edu')}`, {
      existing: [{ ucla_uid: '111111111', email: 'a@ucla.edu' }],
    })
    assert.equal(row.status, 'skip')
    assert.equal(row.issues[0].code, 'already_in_cycle')
  })
})

describe('mergeImportResult', () => {
  it('folds the server outcome into the dry run, keeping rows never sent', () => {
    const rows = validate(
      `${HEADERS}\n${good('111111111', 'a@ucla.edu')}\n,,,,,,,,,x\n${good('333333333', 'c@ucla.edu')}`,
    )
    const result: ApplicationImportResult = {
      ok: false,
      total: 2,
      created: 1,
      updated: 0,
      skipped: 0,
      rejected: 1,
      enqueued_documents: 2,
      errors: [],
      rows: [
        { row: 2, status: 'created', issues: [] },
        { row: 4, status: 'rejected', issues: [{ code: 'bad_email', field: 'email', message: 'email: Invalid email address' }] },
      ],
    }
    const merged = mergeImportResult(rows, result)
    assert.deepEqual(merged.map((r) => [r.rowNumber, r.status]), [[2, 'created'], [3, 'failed'], [4, 'failed']])
    assert.deepEqual(merged[2].issues, [
      { code: 'bad_email', field: 'email', message: 'email: Invalid email address', severity: 'error' },
    ])
  })
})

describe('issueCounts and rowsToCsv', () => {
  it('counts rows per reason, not issues', () => {
    const rows = validate(`${HEADERS}\n,,,a@ucla.edu,2028,,3.9,junior,${DRIVE},${DRIVE}`)
    assert.deepEqual(issueCounts(rows), [['missing_field', 1]])
  })

  it('writes the sheet columns untouched, then row, status and reasons', () => {
    const csv = `${HEADERS}\n12345,Jo,Bruin,a@ucla.edu,2028,Econ,3.9,junior,${DRIVE},${DRIVE}`
    const parsed = parseCsv(csv)
    const out = parseCsv(rowsToCsv(parsed.headers, validate(csv)))
    assert.deepEqual(out.headers, [...parsed.headers, 'Sheet row', 'Import status', 'Import issues'])
    assert.deepEqual(out.rawRows[1], [...parsed.rawRows[1], '2', 'Invalid', 'UCLA UID must be exactly 9 digits'])
  })
})

describe('filterImportRows', () => {
  const rows = validate(
    [
      HEADERS,
      good('111111111', 'ada@ucla.edu'),
      '12345,Grace,Hopper,grace@ucla.edu,2028,Econ,3.9,junior,x,' + DRIVE,
      `222222222,Alan,Turing,alan@ucla.edu,2028,Econ,,junior,${DRIVE},${DRIVE}`,
      `333333333,Kat,Johnson,bad-email,2028,Econ,3.9,junior,${DRIVE},${DRIVE}`,
    ].join('\n'),
  )
  const numbers = (f: Partial<typeof EMPTY_FILTER>) => filterImportRows(rows, { ...EMPTY_FILTER, ...f }).map((r) => r.rowNumber)

  it('an empty filter shows everything, in sheet order', () => {
    assert.deepEqual(numbers({}), [2, 3, 4, 5])
  })

  it('statuses and reasons are each "any of", and AND with each other', () => {
    assert.deepEqual(numbers({ statuses: new Set(['invalid']) }), [3, 5])
    assert.deepEqual(numbers({ codes: new Set(['bad_uid', 'bad_email']) }), [3, 5])
    assert.deepEqual(numbers({ statuses: new Set(['invalid']), codes: new Set(['bad_email']) }), [5])
  })

  it('a warning reason finds rows that still import', () => {
    assert.deepEqual(numbers({ codes: new Set(['gpa_defaulted']) }), [4])
  })

  it('search matches name, email and UID case-insensitively, and a number matches its row', () => {
    assert.deepEqual(numbers({ query: '  GRACE hopper ' }), [3])
    assert.deepEqual(numbers({ query: 'alan@' }), [4])
    assert.deepEqual(numbers({ query: '3333' }), [5])
    assert.deepEqual(numbers({ query: '4' }), [4])
  })
})
