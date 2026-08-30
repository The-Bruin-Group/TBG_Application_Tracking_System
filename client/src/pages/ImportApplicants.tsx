import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, supabaseAnonKey, supabaseUrl } from '../lib/supabase'
import { useCycle } from '../context/CycleContext'
import { Button, Card, SectionHeading, Spinner } from '../components/ui'
import { CheckIcon, ClipboardIcon } from '../components/icons'
import {
  getGoogleFormSyncConfig,
  rotateWebhookSecret,
  testGoogleFormSync,
  type GoogleFormSyncConfig,
} from '../api/applications'
import { analytics } from '../lib/analytics'

/**
 * Bulk import of the applicant roster — either from spreadsheet files or
 * via real-time sync from a Google Form.
 */

interface Field {
  key: string
  label: string
  required: boolean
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

function generateGoogleAppsScript(url: string, key: string, secret: string, cycleId: string) {
  return `/**
 * The Bruin Group — ATS Google Forms Real-Time Sync Script
 *
 * Automatically sends new Google Form submissions to the TBG ATS in real time.
 */

var CONFIG = {
  SUPABASE_URL: "${url}",
  SUPABASE_ANON_KEY: "${key}",
  WEBHOOK_SECRET: "${secret}",
  CYCLE_ID: "${cycleId}",
  STATUS_COLUMN_NAME: "ATS Sync Status",
  TIMESTAMP_COLUMN_NAME: "ATS Synced At"
};

function onOpen() {
  var ui = SpreadsheetApp.getUi();
  ui.createMenu("TBG ATS")
    .addItem("Sync All Unsynced Applications", "syncAllUnsynced")
    .addItem("Test ATS Connection", "testConnection")
    .addSeparator()
    .addItem("Authorize & Install Form Trigger", "setupTrigger")
    .addToUi();
}

function onFormSubmit(e) {
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
    var row = e ? e.range.getRow() : sheet.getLastRow();
    syncRow(sheet, row);
  } catch (err) {
    Logger.log("Error in onFormSubmit: " + err.toString());
  }
}

function setupTrigger() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet();
  var triggers = ScriptApp.getUserTriggers(sheet);
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === "onFormSubmit") {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  ScriptApp.newTrigger("onFormSubmit")
    .forSpreadsheet(sheet)
    .onFormSubmit()
    .create();
    
  SpreadsheetApp.getUi().alert(
    "✅ Trigger Installed Successfully!",
    "Google Forms submissions will now automatically sync to TBG ATS in real time.",
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

function syncRow(sheet, rowNumber) {
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var values = sheet.getRange(rowNumber, 1, 1, sheet.getLastColumn()).getValues()[0];
  var statusColIdx = getOrCreateColumn(sheet, headers, CONFIG.STATUS_COLUMN_NAME);
  var timeColIdx = getOrCreateColumn(sheet, headers, CONFIG.TIMESTAMP_COLUMN_NAME);
  
  var payload = {};
  for (var i = 0; i < headers.length; i++) {
    var header = headers[i];
    if (!header || header === CONFIG.STATUS_COLUMN_NAME || header === CONFIG.TIMESTAMP_COLUMN_NAME) continue;
    var val = values[i];
    if (val instanceof Date) val = val.toISOString();
    payload[header] = String(val !== undefined && val !== null ? val : "").trim();
  }
  
  var result = sendToSupabase(payload);
  if (result.ok) {
    sheet.getRange(rowNumber, statusColIdx).setValue("Synced (" + (result.action || "saved") + ")");
    sheet.getRange(rowNumber, timeColIdx).setValue(new Date().toLocaleString());
  } else {
    sheet.getRange(rowNumber, statusColIdx).setValue("Error: " + (result.error || "Failed"));
    sheet.getRange(rowNumber, timeColIdx).setValue(new Date().toLocaleString());
  }
  return result;
}

function syncAllUnsynced() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow <= 1) {
    SpreadsheetApp.getUi().alert("No applicant data found in this sheet.");
    return;
  }
  
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var statusColIdx = getOrCreateColumn(sheet, headers, CONFIG.STATUS_COLUMN_NAME);
  var statusValues = sheet.getRange(2, statusColIdx, lastRow - 1, 1).getValues();
  var syncedCount = 0;
  var errorCount = 0;
  
  for (var i = 0; i < statusValues.length; i++) {
    var rowNum = i + 2;
    var status = String(statusValues[i][0] || "");
    if (!status.startsWith("Synced")) {
      var res = syncRow(sheet, rowNum);
      if (res.ok) syncedCount++; else errorCount++;
    }
  }
  
  SpreadsheetApp.getUi().alert(
    "Sync Complete",
    "Processed rows.\\n✅ Synced: " + syncedCount + "\\n⚠️ Errors: " + errorCount,
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

function sendToSupabase(payload) {
  var endpoint = CONFIG.SUPABASE_URL.replace(/\\/+$/, "") + "/rest/v1/rpc/sync_form_submission";
  var body = {
    payload: payload,
    p_secret: CONFIG.WEBHOOK_SECRET,
    p_cycle: CONFIG.CYCLE_ID || null
  };
  var options = {
    method: "post",
    contentType: "application/json",
    headers: {
      "apikey": CONFIG.SUPABASE_ANON_KEY,
      "Authorization": "Bearer " + CONFIG.SUPABASE_ANON_KEY
    },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  };
  try {
    var response = UrlFetchApp.fetch(endpoint, options);
    var code = response.getResponseCode();
    var text = response.getContentText();
    if (code >= 200 && code < 300) {
      return JSON.parse(text);
    } else {
      return { ok: false, error: "HTTP " + code + ": " + text };
    }
  } catch (err) {
    return { ok: false, error: err.toString() };
  }
}

function testConnection() {
  var ui = SpreadsheetApp.getUi();
  var testPayload = {
    "Email": "ats_test_connection@bruingroup.org",
    "First Name": "Connection",
    "Last Name": "Test",
    "Graduation Year": "2028",
    "Major": "Business Economics",
    "GPA": "3.95",
    "Why The Bruin Group?": "Connection verification test from Google Sheets."
  };
  var res = sendToSupabase(testPayload);
  if (res.ok) {
    ui.alert("✅ Connection Successful!", "Connected to cycle: " + (res.cycle_name || "Active Cycle") + "\\nCandidate: " + res.name, ui.ButtonSet.OK);
  } else {
    ui.alert("❌ Connection Failed", "Error: " + (res.error || JSON.stringify(res)), ui.ButtonSet.OK);
  }
}

function getOrCreateColumn(sheet, headers, columnName) {
  for (var i = 0; i < headers.length; i++) {
    if (headers[i] === columnName) return i + 1;
  }
  var newColIdx = headers.length + 1;
  sheet.getRange(1, newColIdx).setValue(columnName);
  headers.push(columnName);
  return newColIdx;
}`
}

export default function ImportApplicants() {
  const { cycle } = useCycle()
  const [tab, setTab] = useState<'upload' | 'google_form'>('upload')

  // Spreadsheet upload state
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [result, setResult] = useState<ImportResult | null>(null)
  const [busy, setBusy] = useState<'reading' | 'checking' | 'importing' | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [done, setDone] = useState<ImportResult | null>(null)

  // Google Form Sync state
  const [syncConfig, setSyncConfig] = useState<GoogleFormSyncConfig | null>(null)
  const [loadingConfig, setLoadingConfig] = useState(false)
  const [copiedScript, setCopiedScript] = useState(false)
  const [copiedSecret, setCopiedSecret] = useState(false)
  const [testingSync, setTestingSync] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null)
  const [showSecret, setShowSecret] = useState(false)

  // Load sync config when cycle or tab changes
  useEffect(() => {
    if (tab !== 'google_form' || !cycle) return
    let active = true
    setLoadingConfig(true)
    getGoogleFormSyncConfig(cycle.id)
      .then((cfg) => {
        if (active) setSyncConfig(cfg)
      })
      .catch(() => {
        if (active) setSyncConfig(null)
      })
      .finally(() => {
        if (active) setLoadingConfig(false)
      })
    return () => {
      active = false
    }
  }, [tab, cycle])

  const missingRequired = useMemo(
    () => FIELDS.filter((f) => f.required && !mapping[f.key]),
    [mapping],
  )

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
    const { data, error } = await supabase.rpc('import_applications', {
      rows: mappedRows,
      dry_run: dryRun,
      p_cycle: cycle.id,
    })
    setBusy(null)

    if (error) {
      setResult({
        ok: false,
        dry_run: dryRun,
        created: 0,
        updated: 0,
        errors: [{ row: 0, field: '', message: error.message }],
      })
      return
    }
    const payload = data as ImportResult
    if (dryRun) setResult(payload)
    else {
      analytics.importApplicants({ count: (payload.created || 0) + (payload.updated || 0), cycle_id: cycle.id })
      setDone(payload)
      setResult(null)
    }
  }

  async function handleRotateSecret() {
    if (!cycle) return
    if (!window.confirm('Rotate webhook secret? You will need to update it in your Google Sheet Apps Script.')) return
    try {
      const newSecret = await rotateWebhookSecret(cycle.id)
      setSyncConfig((prev) => (prev ? { ...prev, webhook_secret: newSecret } : null))
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to rotate secret')
    }
  }

  async function handleTestConnection() {
    if (!cycle || !syncConfig) return
    setTestingSync(true)
    setTestResult(null)
    try {
      const res = await testGoogleFormSync(
        {
          Email: 'connection_test@bruingroup.org',
          'First Name': 'Integration',
          'Last Name': 'Test',
          'Graduation Year': '2028',
          Major: 'Business Economics',
          GPA: '3.90',
          'Why The Bruin Group?': 'Simulated webhook connection test from ATS.',
        },
        syncConfig.webhook_secret,
        cycle.id,
      )
      if (res.ok) {
        setTestResult({
          ok: true,
          message: `Success! Synced test candidate "${res.name}" into ${res.cycle_name} (${res.action}).`,
        })
      } else {
        setTestResult({
          ok: false,
          message: res.error || 'Connection failed.',
        })
      }
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Failed to connect to webhook RPC.',
      })
    } finally {
      setTestingSync(false)
    }
  }

  const generatedScript = useMemo(() => {
    if (!syncConfig || !cycle) return ''
    return generateGoogleAppsScript(
      supabaseUrl,
      supabaseAnonKey,
      syncConfig.webhook_secret,
      cycle.id,
    )
  }, [syncConfig, cycle])

  const canCheck = sheet && missingRequired.length === 0 && !busy

  return (
    <div className="flex flex-col gap-6">
      <SectionHeading
        title="Import applicants"
        subtitle={
          cycle
            ? `Load candidate submissions into ${cycle.name}.`
            : 'Load candidate submissions.'
        }
      />

      {/* Tabs */}
      <div className="flex border-b border-slate-200">
        <button
          onClick={() => setTab('upload')}
          className={`flex items-center gap-2 border-b-2 px-5 py-3 text-sm font-medium transition-colors ${
            tab === 'upload'
              ? 'border-bruin-600 font-semibold text-bruin-600'
              : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-700'
          }`}
        >
          <span>📁</span>
          <span>Spreadsheet File Upload</span>
        </button>
        <button
          onClick={() => setTab('google_form')}
          className={`flex items-center gap-2 border-b-2 px-5 py-3 text-sm font-medium transition-colors ${
            tab === 'google_form'
              ? 'border-bruin-600 font-semibold text-bruin-600'
              : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-700'
          }`}
        >
          <span>⚡</span>
          <span>Google Forms Real-Time Sync</span>
          <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
            Real-time
          </span>
        </button>
      </div>

      {!cycle && (
        <Card className="border-warning/30 bg-warning-bg">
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
        <Card className="border-warning/30 bg-warning-bg">
          <p className="text-sm text-slate-800">
            You are importing into <strong>{cycle.name}</strong>, which is not the live
            cycle. That is allowed — just make sure it is the one you meant.
          </p>
        </Card>
      )}

      {/* ========================================================================= */}
      {/* TAB 1: FILE UPLOAD                                                        */}
      {/* ========================================================================= */}
      {tab === 'upload' && (
        <div className="flex flex-col gap-6">
          {done && (
            <Card className="border-success/30 bg-success-bg">
              <p className="text-sm font-medium text-success-fg">
                Imported {done.created} new {done.created === 1 ? 'applicant' : 'applicants'}
                {done.updated > 0 && `, updated ${done.updated} existing`}.
              </p>
              <p className="mt-1 text-sm text-success-fg">
                They are in the application round now. Head to Applicants to see them.
              </p>
            </Card>
          )}

          {/* Step 1 */}
          <Card className="px-6 py-5">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Step 1</p>
            <h3 className="mt-1 text-base font-semibold text-slate-900">Choose a spreadsheet</h3>
            <p className="mt-1 text-sm text-slate-600">
              An .xlsx or .csv file with one applicant per row and headers in the first row.
              Column names do not have to match anything — you will map them next.
            </p>

            <label className="mt-4 inline-flex cursor-pointer items-center gap-2 rounded-md border border-slate-300 px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
              <input
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={handleFile}
                className="hidden"
              />
              {busy === 'reading' ? 'Reading…' : sheet ? 'Choose a different file' : 'Choose file'}
            </label>

            {sheet && (
              <p className="mt-3 text-sm text-slate-600">
                <span className="font-medium text-slate-800">{sheet.filename}</span> — {sheet.rows.length}{' '}
                {sheet.rows.length === 1 ? 'row' : 'rows'}, {sheet.headers.length} columns
              </p>
            )}
            {fileError && <p className="mt-2 text-sm text-danger-fg">{fileError}</p>}
          </Card>

          {/* Step 2 */}
          {sheet && (
            <Card className="px-6 py-5">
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
                      {field.required && <span className="ml-1 text-danger">*</span>}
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
                      className={`rounded-md border px-3 py-2 text-sm outline-none ${
                        field.required && !mapping[field.key]
                          ? 'border-danger bg-danger-bg'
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
                <p className="mt-3 text-sm text-danger-fg">
                  Still needed: {missingRequired.map((f) => f.label).join(', ')}
                </p>
              )}
            </Card>
          )}

          {/* Step 3 */}
          {sheet && (
            <Card className="px-6 py-5">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Step 3</p>
              <h3 className="mt-1 text-base font-semibold text-slate-900">Check, then import</h3>
              <p className="mt-1 text-sm text-slate-600">
                Checking validates every row without writing anything.
              </p>

              <div className="mt-4 overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full min-w-[40rem] text-sm">
                  <thead className="bg-slate-50 text-left text-[11px] font-semibold uppercase tracking-[0.05em] text-slate-500">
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
                <Button variant="secondary" onClick={() => run(true)} disabled={!canCheck}>
                  {busy === 'checking' ? 'Checking…' : 'Check rows'}
                </Button>
                <Button onClick={() => run(false)} disabled={!result?.ok || busy !== null}>
                  {busy === 'importing'
                    ? 'Importing…'
                    : result?.ok
                      ? `Import ${result.created + result.updated} rows`
                      : 'Import'}
                </Button>
              </div>

              {result?.ok && (
                <p className="mt-3 rounded-lg bg-success-bg px-3 py-2 text-sm text-success-fg">
                  All {mappedRows.length} rows are valid — {result.created} new,{' '}
                  {result.updated} already in this cycle and will be updated.
                </p>
              )}

              {result && !result.ok && (
                <div className="mt-3 rounded-lg border border-danger/30 bg-danger-bg p-3">
                  <p className="text-sm font-medium text-danger-fg">
                    {result.errors.length} {result.errors.length === 1 ? 'problem' : 'problems'} — nothing was imported.
                  </p>
                  <ul className="mt-2 flex max-h-56 flex-col gap-1 overflow-y-auto text-sm text-danger-fg">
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
      )}

      {/* ========================================================================= */}
      {/* TAB 2: GOOGLE FORMS REAL-TIME SYNC                                        */}
      {/* ========================================================================= */}
      {tab === 'google_form' && (
        <div className="flex flex-col gap-6">
          {loadingConfig ? (
            <Card>
              <Spinner label="Loading webhook configuration" />
            </Card>
          ) : !syncConfig ? (
            <Card className="p-6">
              <p className="text-sm text-danger-fg">
                Could not load sync settings for this cycle. Please make sure you are signed in as an admin.
              </p>
            </Card>
          ) : (
            <>
              {/* Status Header Card */}
              <Card className="border-info/30 bg-info-bg px-6 py-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                      Live Ingestion Ready
                    </span>
                    <h3 className="mt-2 text-base font-semibold text-slate-900">
                      Real-time Google Forms &rarr; TBG ATS Sync
                    </h3>
                    <p className="mt-1 text-sm text-slate-600">
                      New responses submitted on your Google Form will stream directly into{' '}
                      <strong>{syncConfig.cycle_name}</strong> within seconds.
                    </p>
                  </div>

                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={handleTestConnection}
                    disabled={testingSync}
                  >
                    {testingSync ? 'Testing…' : '🧪 Send Test Submission'}
                  </Button>
                </div>

                {testResult && (
                  <div
                    className={`mt-4 rounded-lg p-3 text-sm ${
                      testResult.ok
                        ? 'border border-success/30 bg-white text-success-fg'
                        : 'border border-danger/30 bg-white text-danger-fg'
                    }`}
                  >
                    {testResult.message}
                  </div>
                )}
              </Card>

              {/* 3-Step Setup Guide */}
              <Card className="space-y-6 px-6 py-6">
                <div>
                  <h3 className="text-base font-semibold text-slate-900">Setup in 3 Easy Steps</h3>
                  <p className="mt-0.5 text-sm text-slate-500">
                    Follow these steps once per Google Form to enable automated syncing.
                  </p>
                </div>

                {/* Step 1 */}
                <div className="flex gap-4 border-t border-slate-100 pt-5">
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-bruin-100 text-xs font-bold text-bruin-700">
                    1
                  </div>
                  <div>
                    <h4 className="text-sm font-semibold text-slate-800">
                      Link your Google Form to a Google Sheet
                    </h4>
                    <p className="mt-1 text-sm text-slate-600">
                      Open your Google Form &rarr; click <strong>Responses</strong> tab &rarr; click{' '}
                      <strong>Link to Sheets</strong> (the green Google Sheets icon).
                    </p>
                  </div>
                </div>

                {/* Step 2 */}
                <div className="flex gap-4 border-t border-slate-100 pt-5">
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-bruin-100 text-xs font-bold text-bruin-700">
                    2
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-sm font-semibold text-slate-800">
                        Paste the ATS Sync Script into Google Sheets
                      </h4>
                      <Button
                        size="sm"
                        onClick={() => {
                          navigator.clipboard.writeText(generatedScript)
                          setCopiedScript(true)
                          setTimeout(() => setCopiedScript(false), 2500)
                        }}
                      >
                        {copiedScript ? (
                          <>
                            <CheckIcon /> Copied to Clipboard!
                          </>
                        ) : (
                          <>
                            <ClipboardIcon /> Copy Pre-Filled Apps Script
                          </>
                        )}
                      </Button>
                    </div>

                    <p className="mt-1 text-sm text-slate-600">
                      In your linked Google Sheet, click <strong>Extensions &rarr; Apps Script</strong>, delete any
                      existing placeholder code, and paste the code below.
                    </p>

                    <div className="relative mt-3">
                      <pre className="max-h-56 overflow-auto rounded-lg border border-slate-200 bg-slate-900 p-4 font-mono text-xs text-slate-200">
                        {generatedScript}
                      </pre>
                    </div>
                  </div>
                </div>

                {/* Step 3 */}
                <div className="flex gap-4 border-t border-slate-100 pt-5">
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-bruin-100 text-xs font-bold text-bruin-700">
                    3
                  </div>
                  <div>
                    <h4 className="text-sm font-semibold text-slate-800">
                      Install the Automatic Trigger & Test
                    </h4>
                    <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-sm text-slate-600">
                      <li>Save the script in Apps Script (`Cmd + S` or `Ctrl + S`).</li>
                      <li>Refresh your Google Sheet. You will see a new menu item called <strong>"TBG ATS"</strong>.</li>
                      <li>Click <strong>TBG ATS &rarr; Authorize & Install Form Trigger</strong> and grant permissions.</li>
                      <li>Click <strong>TBG ATS &rarr; Test ATS Connection</strong> to confirm everything is linked!</li>
                    </ol>
                  </div>
                </div>
              </Card>

              {/* Webhook Credentials & Settings */}
              <Card className="px-6 py-5">
                <h3 className="text-sm font-semibold text-slate-900">Webhook Connection Details</h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  Credentials used by Google Apps Script to authenticate with Supabase.
                </p>

                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <div>
                    <span className="text-xs font-medium text-slate-500">Webhook Ingestion Endpoint</span>
                    <div className="mt-1 flex items-center justify-between rounded-md border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-700">
                      <span className="truncate">{supabaseUrl}/rest/v1/rpc/sync_form_submission</span>
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-slate-500">Cycle Webhook Secret</span>
                      <button
                        onClick={handleRotateSecret}
                        className="text-[11px] font-medium text-bruin-600 hover:underline"
                      >
                        Rotate secret
                      </button>
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-xs text-slate-700">
                      <span>{showSecret ? syncConfig.webhook_secret : '••••••••••••••••••••••••••••••••'}</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setShowSecret(!showSecret)}
                          className="text-xs text-slate-500 hover:text-slate-800"
                        >
                          {showSecret ? 'Hide' : 'Show'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText(syncConfig.webhook_secret)
                            setCopiedSecret(true)
                            setTimeout(() => setCopiedSecret(false), 2000)
                          }}
                          className="text-xs font-medium text-bruin-600 hover:underline"
                        >
                          {copiedSecret ? 'Copied!' : 'Copy'}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </Card>

              {/* Resilience FAQ */}
              <Card className="px-6 py-5">
                <h3 className="text-sm font-semibold text-slate-900">How the Sync Handles Changes</h3>
                <div className="mt-3 grid gap-4 sm:grid-cols-3 text-sm">
                  <div className="rounded-lg border border-slate-100 bg-slate-50 p-3.5">
                    <div className="font-semibold text-slate-800">Fuzzy Question Matching</div>
                    <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                      Rephrasing questions (e.g. <em>"First Name:"</em> vs <em>"Legal First Name"</em>) is automatically recognized using keyword hint detection.
                    </p>
                  </div>

                  <div className="rounded-lg border border-slate-100 bg-slate-50 p-3.5">
                    <div className="font-semibold text-slate-800">Question Reordering</div>
                    <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                      Moving questions around in your Google Form is 100% safe because the engine keys by question title, not column index.
                    </p>
                  </div>

                  <div className="rounded-lg border border-slate-100 bg-slate-50 p-3.5">
                    <div className="font-semibold text-slate-800">Google Drive Resumes</div>
                    <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                      Google Drive resume links are saved into documents and open directly in Google Drive from the candidate drawer.
                    </p>
                  </div>
                </div>
              </Card>
            </>
          )}
        </div>
      )}
    </div>
  )
}
