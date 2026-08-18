import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useCycle } from '../context/CycleContext'
import { Card, SectionHeading } from '../components/ui'

/**
 * Bulk import of the applicant roster from a spreadsheet.
 *
 * The shape of the file is not knowable in advance — every year's export looks
 * a little different — so rather than demanding exact headers, this reads
 * whatever columns exist and asks which is which. Guessed mappings are only a
 * starting point; the admin confirms them.
 *
 * Nothing is written until the database has validated every row. The import RPC
 * runs the same validation twice: once as a dry run for this preview, then again
 * for real inside a transaction, so a mis-mapped column can never leave half a
 * cohort behind.
 */

/** A field the importer can fill, and how hard it looks for it. */
interface Field {
  key: string
  label: string
  required: boolean
  /** Lowercased fragments that suggest a spreadsheet column maps here. */
  hints: string[]
}

const FIELDS: Field[] = [
  { key: 'first_name', label: 'First name', required: true, hints: ['first name', 'firstname', 'first'] },
  { key: 'last_name', label: 'Last name', required: true, hints: ['last name', 'lastname', 'surname', 'last'] },
  { key: 'middle_name', label: 'Middle name', required: false, hints: ['middle'] },
  { key: 'email', label: 'Email', required: true, hints: ['email', 'e-mail', 'ucla email'] },
  { key: 'phone', label: 'Phone', required: false, hints: ['phone', 'mobile', 'cell'] },
  { key: 'grad_year', label: 'Graduation year', required: true, hints: ['grad', 'graduation', 'class of', 'year'] },
  { key: 'standing', label: 'Standing', required: false, hints: ['standing', 'class standing', 'academic year'] },
  { key: 'majors', label: 'Major(s)', required: true, hints: ['major', 'majors', 'course of study'] },
  { key: 'minor', label: 'Minor', required: false, hints: ['minor'] },
  { key: 'gpa', label: 'GPA', required: true, hints: ['gpa', 'grade point'] },
  { key: 'why_tbg', label: 'Why The Bruin Group', required: false, hints: ['why tbg', 'why the bruin', 'why bruin'] },
  { key: 'why_consulting', label: 'Why consulting', required: false, hints: ['why consulting', 'consulting'] },
  { key: 'fun', label: 'Fun question', required: false, hints: ['fun', 'something about you', 'not on your resume'] },
  { key: 'additional_comments', label: 'Additional comments', required: false, hints: ['additional', 'anything else', 'comments'] },
]

interface Sheet {
  filename: string
  headers: string[]
  rows: Record<string, string>[]
}

interface ImportResult {
  ok: boolean
  dry_run: boolean
  created: number
  updated: number
  errors: { row: number; field: string; message: string }[]
}

/** Best-guess mapping from spreadsheet headers to fields. Confirmed by the admin. */
function guessMapping(headers: string[]): Record<string, string> {
  const mapping: Record<string, string> = {}
  const taken = new Set<string>()

  for (const field of FIELDS) {
    const match = headers.find((h) => {
      if (taken.has(h)) return false
      const norm = h.toLowerCase().trim()
      return field.hints.some((hint) => norm === hint || norm.includes(hint))
    })
    if (match) {
      mapping[field.key] = match
      taken.add(match)
    }
  }
  return mapping
}

async function readSheet(file: File): Promise<Sheet> {
  // exceljs is ~1MB and only this screen needs it, so it loads on demand.
  const ExcelJS = await import('exceljs')
  const workbook = new ExcelJS.Workbook()

  if (file.name.toLowerCase().endsWith('.csv')) {
    const text = await file.text()
    return parseCsv(file.name, text)
  }

  await workbook.xlsx.load(await file.arrayBuffer())
  const sheet = workbook.worksheets[0]
  if (!sheet) throw new Error('That workbook has no sheets in it.')

  const headers: string[] = []
  sheet.getRow(1).eachCell({ includeEmpty: false }, (cell, col) => {
    headers[col - 1] = String(cell.value ?? '').trim()
  })

  const rows: Record<string, string>[] = []
  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return
    const record: Record<string, string> = {}
    let hasValue = false
    headers.forEach((header, i) => {
      if (!header) return
      const raw = row.getCell(i + 1).value
      const value = raw && typeof raw === 'object' && 'text' in raw ? String(raw.text) : String(raw ?? '')
      record[header] = value.trim()
      if (record[header]) hasValue = true
    })
    if (hasValue) rows.push(record)
  })

  return { filename: file.name, headers: headers.filter(Boolean), rows }
}

/** Minimal CSV reader — handles quoted fields and embedded commas/newlines. */
function parseCsv(filename: string, text: string): Sheet {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false

  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"'
        i++
      } else if (char === '"') quoted = false
      else cell += char
    } else if (char === '"') quoted = true
    else if (char === ',') {
      row.push(cell)
      cell = ''
    } else if (char === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else if (char !== '\r') cell += char
  }
  if (cell || row.length) {
    row.push(cell)
    rows.push(row)
  }

  const headers = (rows.shift() ?? []).map((h) => h.trim())
  const records = rows
    .filter((r) => r.some((c) => c.trim()))
    .map((r) => Object.fromEntries(headers.map((h, i) => [h, (r[i] ?? '').trim()])))

  return { filename, headers: headers.filter(Boolean), rows: records }
}

export default function ImportApplicants() {
  const { cycle } = useCycle()
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [result, setResult] = useState<ImportResult | null>(null)
  const [busy, setBusy] = useState<'reading' | 'checking' | 'importing' | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [done, setDone] = useState<ImportResult | null>(null)

  const missingRequired = useMemo(
    () => FIELDS.filter((f) => f.required && !mapping[f.key]),
    [mapping],
  )

  /** The rows as the database will see them, after applying the mapping. */
  const mappedRows = useMemo(() => {
    if (!sheet) return []
    return sheet.rows.map((row) => {
      const out: Record<string, string> = {}
      for (const field of FIELDS) {
        const column = mapping[field.key]
        if (column && row[column]) out[field.key] = row[column]
      }
      return out
    })
  }, [sheet, mapping])

  async function handleFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return
    setBusy('reading')
    setFileError(null)
    setResult(null)
    setDone(null)
    try {
      const parsed = await readSheet(file)
      if (parsed.rows.length === 0) {
        setFileError('That file has headers but no rows under them.')
        setSheet(null)
      } else {
        setSheet(parsed)
        setMapping(guessMapping(parsed.headers))
      }
    } catch (err) {
      setFileError(
        err instanceof Error ? err.message : 'That file could not be read as a spreadsheet.',
      )
      setSheet(null)
    }
    setBusy(null)
  }

  async function run(dryRun: boolean) {
    if (!cycle) return
    setBusy(dryRun ? 'checking' : 'importing')
    // Import into the cycle being viewed, not whichever one happens to be live.
    const { data, error } = await supabase.rpc('import_applications', {
      rows: mappedRows,
      dry_run: dryRun,
      p_cycle: cycle.id,
    })
    setBusy(null)

    if (error) {
      setResult({ ok: false, dry_run: dryRun, created: 0, updated: 0, errors: [{ row: 0, field: '', message: error.message }] })
      return
    }
    const payload = data as ImportResult
    if (dryRun) setResult(payload)
    else {
      setDone(payload)
      setResult(null)
    }
  }

  const canCheck = sheet && missingRequired.length === 0 && !busy

  return (
    <div className="flex flex-col gap-6">
      <SectionHeading
        title="Import applicants"
        subtitle={
          cycle
            ? `Load the applicant roster from a spreadsheet into ${cycle.name}.`
            : 'Load the applicant roster from a spreadsheet.'
        }
      />

      {!cycle && (
        <Card className="border-gold-300 bg-gold-100/40">
          <p className="text-sm text-slate-800">
            There is no cycle to import into yet.{' '}
            <Link to="/cycles" className="font-medium text-bruin-700 underline">
              Start a recruitment cycle
            </Link>{' '}
            first — it also sets up the written prompts these essays are stored against.
          </p>
        </Card>
      )}

      {cycle && !cycle.is_active && (
        <Card className="border-gold-300 bg-gold-100/40">
          <p className="text-sm text-slate-800">
            You are importing into <strong>{cycle.name}</strong>, which is not the live
            cycle. That is allowed — just make sure it is the one you meant.
          </p>
        </Card>
      )}

      {done && (
        <Card className="border-green-300 bg-green-50">
          <p className="text-sm font-medium text-green-900">
            Imported {done.created} new {done.created === 1 ? 'applicant' : 'applicants'}
            {done.updated > 0 && `, updated ${done.updated} existing`}.
          </p>
          <p className="mt-1 text-sm text-green-800">
            They are in the application round now. Head to Applicants to see them.
          </p>
        </Card>
      )}

      {/* ---- step 1: the file ------------------------------------------- */}
      <Card>
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Step 1</p>
        <h3 className="mt-1 text-base font-semibold text-slate-900">Choose a spreadsheet</h3>
        <p className="mt-1 text-sm text-slate-600">
          An .xlsx or .csv file with one applicant per row and headers in the first row.
          Column names do not have to match anything — you will map them next.
        </p>

        <label className="mt-3 inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
          <input
            type="file"
            accept=".xlsx,.xls,.csv"
            onChange={handleFile}
            className="hidden"
          />
          {busy === 'reading' ? 'Reading…' : sheet ? 'Choose a different file' : 'Choose file'}
        </label>

        {sheet && (
          <p className="mt-2 text-sm text-slate-600">
            <span className="font-medium text-slate-800">{sheet.filename}</span> — {sheet.rows.length}{' '}
            {sheet.rows.length === 1 ? 'row' : 'rows'}, {sheet.headers.length} columns
          </p>
        )}
        {fileError && <p className="mt-2 text-sm text-red-700">{fileError}</p>}
      </Card>

      {/* ---- step 2: the mapping ---------------------------------------- */}
      {sheet && (
        <Card>
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Step 2</p>
          <h3 className="mt-1 text-base font-semibold text-slate-900">Match the columns</h3>
          <p className="mt-1 text-sm text-slate-600">
            We guessed from the header names. Correct anything we got wrong.
          </p>

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {FIELDS.map((field) => (
              <label key={field.key} className="flex flex-col gap-1">
                <span className="text-xs font-medium text-slate-600">
                  {field.label}
                  {field.required && <span className="ml-1 text-red-600">*</span>}
                </span>
                <select
                  value={mapping[field.key] ?? ''}
                  onChange={(e) =>
                    setMapping((prev) => {
                      const next = { ...prev }
                      if (e.target.value) next[field.key] = e.target.value
                      else delete next[field.key]
                      return next
                    })
                  }
                  className={`rounded-lg border px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500 ${
                    field.required && !mapping[field.key]
                      ? 'border-red-300 bg-red-50'
                      : 'border-slate-300'
                  }`}
                >
                  <option value="">— not in this file —</option>
                  {sheet.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>

          {missingRequired.length > 0 && (
            <p className="mt-3 text-sm text-red-700">
              Still needed: {missingRequired.map((f) => f.label).join(', ')}
            </p>
          )}
        </Card>
      )}

      {/* ---- step 3: preview -------------------------------------------- */}
      {sheet && (
        <Card>
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Step 3</p>
          <h3 className="mt-1 text-base font-semibold text-slate-900">Check, then import</h3>
          <p className="mt-1 text-sm text-slate-600">
            Checking validates every row without writing anything.
          </p>

          <div className="mt-3 overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full min-w-[40rem] text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-3 py-2">#</th>
                  <th className="px-3 py-2">Name</th>
                  <th className="px-3 py-2">Email</th>
                  <th className="px-3 py-2">Grad</th>
                  <th className="px-3 py-2">Major</th>
                  <th className="px-3 py-2">GPA</th>
                </tr>
              </thead>
              <tbody>
                {mappedRows.slice(0, 5).map((row, i) => (
                  <tr key={i} className="border-t border-slate-100">
                    <td className="px-3 py-2 text-slate-400">{i + 1}</td>
                    <td className="px-3 py-2 text-slate-800">
                      {[row.first_name, row.last_name].filter(Boolean).join(' ') || (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-slate-600">{row.email || '—'}</td>
                    <td className="px-3 py-2 text-slate-600">{row.grad_year || '—'}</td>
                    <td className="px-3 py-2 text-slate-600">{row.majors || '—'}</td>
                    <td className="px-3 py-2 text-slate-600">{row.gpa || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {mappedRows.length > 5 && (
            <p className="mt-2 text-xs text-slate-500">
              Showing the first 5 of {mappedRows.length}.
            </p>
          )}

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              onClick={() => run(true)}
              disabled={!canCheck}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              {busy === 'checking' ? 'Checking…' : 'Check rows'}
            </button>
            <button
              onClick={() => run(false)}
              disabled={!result?.ok || busy !== null}
              className="rounded-lg bg-bruin-600 px-3 py-2 text-sm font-semibold text-white hover:bg-bruin-700 disabled:opacity-50"
            >
              {busy === 'importing'
                ? 'Importing…'
                : result?.ok
                  ? `Import ${result.created + result.updated} rows`
                  : 'Import'}
            </button>
          </div>

          {result?.ok && (
            <p className="mt-3 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800">
              All {mappedRows.length} rows are valid — {result.created} new,{' '}
              {result.updated} already in this cycle and will be updated.
            </p>
          )}

          {result && !result.ok && (
            <div className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3">
              <p className="text-sm font-medium text-red-900">
                {result.errors.length} {result.errors.length === 1 ? 'problem' : 'problems'} — nothing was imported.
              </p>
              <ul className="mt-2 flex max-h-56 flex-col gap-1 overflow-y-auto text-sm text-red-800">
                {result.errors.map((e, i) => (
                  <li key={i}>
                    {e.row > 0 && <span className="font-medium">Row {e.row}: </span>}
                    {e.message}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      )}
    </div>
  )
}
