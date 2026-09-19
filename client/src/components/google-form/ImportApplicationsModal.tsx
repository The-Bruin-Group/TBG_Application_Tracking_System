import { useState, useEffect, useRef } from 'react'
import { parseCsv, type ParsedCsv } from '../../lib/csv'
import { getQuestions, importApplications, type Question, type ApplicationImportResult, type ApplicationImportRow } from '../../api/applications'
import { apiGet } from '../../lib/api'
import { Button, Spinner } from '../ui'
import { CheckIcon, XIcon } from '../icons'

export interface ImportApplicationsModalProps {
  isOpen: boolean
  onClose: () => void
  cycleId: string
  cycleName: string
  onSuccess?: (result: ApplicationImportResult) => void
}

interface FieldDef {
  key: string
  label: string
  required: boolean
  description: string
  matchers: string[]
  excludeMatchers?: string[]
  /**
   * Not required, but its absence is worth a warning rather than silence. Only
   * ucla_uid uses this: a historical import off a form that never asked for one
   * has to be possible, but a normal import without it should not slip through
   * unnoticed — the UID is what links an application to its account and what
   * matches an applicant across cycles.
   */
  warnIfUnmapped?: boolean
}

const STANDARD_FIELDS: FieldDef[] = [
  { key: 'ucla_uid', label: 'UCLA UID (9 digits)', required: false, warnIfUnmapped: true, description: '9-digit student ID number — leave unmapped only for a historical import', matchers: ['uid', 'ucla id', 'student id', 'ucla_uid', 'id number'] },
  { key: 'first_name', label: 'First Name', required: true, description: 'Applicant given name', matchers: ['first name', 'first', 'given name', 'first_name'] },
  { key: 'middle_name', label: 'Middle Name', required: false, description: 'Optional middle name', matchers: ['middle name', 'middle', 'middle_name'] },
  { key: 'last_name', label: 'Last Name', required: true, description: 'Applicant surname', matchers: ['last name', 'last', 'surname', 'family name', 'last_name'] },
  { key: 'email', label: 'Email Address', required: true, description: 'Contact email address', matchers: ['email', 'email address', 'e-mail'] },
  { key: 'phone', label: 'Phone Number', required: false, description: 'Contact phone number', matchers: ['phone', 'phone number', 'cell', 'mobile'] },
  { key: 'grad_year', label: 'Graduation Year', required: true, description: '4-digit year (e.g. 2028)', matchers: ['grad year', 'graduation year', 'grad_year', 'class of'] },
  { key: 'majors', label: 'Major(s)', required: true, description: 'Primary & secondary majors', matchers: ['major', 'majors', 'field of study', 'primary major'] },
  { key: 'minor', label: 'Minor', required: false, description: 'Academic minor', matchers: ['minor'] },
  { key: 'gpa', label: 'GPA', required: false, description: '0.00 - 4.30 scale (defaults to 4.0)', matchers: ['gpa', 'cumulative gpa', 'grade point average'] },
  { key: 'standing', label: 'Standing', required: false, description: 'freshman / sophomore / junior / senior', matchers: ['standing', 'class standing', 'year in school'] },
  { key: 'resume_url', label: 'Resume (Drive Link)', required: true, description: 'Google Drive URL for standard resume', matchers: ['resume', 'cv', 'standard resume'], excludeMatchers: ['blind', 'name blocked', 'name-blocked', 'redacted'] },
  { key: 'name_blocked_resume_url', label: 'Name-Blocked Resume (Drive Link)', required: true, description: 'Google Drive URL for blind resume', matchers: ['blind', 'name blocked', 'name-blocked', 'redacted', 'blind resume', 'name_blocked_resume'] },
  { key: 'headshot_url', label: 'Headshot (Drive Link)', required: false, description: 'Optional Google Drive image URL', matchers: ['headshot', 'photo', 'picture', 'avatar'] },
]

function autoMatchHeader(field: FieldDef, headers: string[]): string {
  const normHeaders = headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ' ').trim())
  for (let i = 0; i < headers.length; i++) {
    const raw = headers[i].toLowerCase()
    const norm = normHeaders[i]

    if (field.excludeMatchers?.some((ex) => raw.includes(ex) || norm.includes(ex))) {
      continue
    }

    if (field.matchers.some((m) => raw.includes(m) || norm.includes(m))) {
      return headers[i]
    }
  }
  return ''
}

function isValidDriveUrl(url?: string): boolean {
  if (!url) return false
  return /^https?:\/\/(drive|docs)\.google\.com\//i.test(url.trim())
}

interface ValidationRow {
  rowNumber: number
  ucla_uid: string
  first_name: string
  middle_name?: string
  last_name: string
  email: string
  phone?: string
  grad_year: number
  standing?: any
  majors: string
  minor?: string
  gpa: number
  resume_url: string
  name_blocked_resume_url: string
  headshot_url?: string
  responses: Record<string, string>
  status: 'new' | 'overwrite' | 'skip' | 'invalid'
  errors: string[]
}

export function ImportApplicationsModal({
  isOpen,
  onClose,
  cycleId,
  cycleName,
  onSuccess,
}: ImportApplicationsModalProps) {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1)
  const [fileName, setFileName] = useState('')
  const [parsedCsv, setParsedCsv] = useState<ParsedCsv | null>(null)
  const [columnMapping, setColumnMapping] = useState<Record<string, string>>({})
  const [questionMapping, setQuestionMapping] = useState<Record<string, string>>({})
  const [questions, setQuestions] = useState<Question[]>([])
  const [overwrite, setOverwrite] = useState(false)

  // Validation & dry run state
  const [existingApplicants, setExistingApplicants] = useState<{ id: string; ucla_uid?: string; email: string }[]>([])
  const [validatedRows, setValidatedRows] = useState<ValidationRow[]>([])

  // Submission state
  const [submitting, setSubmitting] = useState(false)
  const [importResult, setImportResult] = useState<ApplicationImportResult | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const fileInputRef = useRef<HTMLInputElement>(null)

  // Reset modal state when closed or opened
  useEffect(() => {
    if (!isOpen) {
      setStep(1)
      setFileName('')
      setParsedCsv(null)
      setColumnMapping({})
      setQuestionMapping({})
      setValidatedRows([])
      setImportResult(null)
      setSubmitError(null)
      setOverwrite(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    } else {
      // Load questions for the active cycle
      getQuestions(cycleId)
        .then((qs) => setQuestions(qs))
        .catch((err) => console.error('Failed to load cycle questions', err))

      // Load existing applications to cross-reference
      apiGet<{ id: string; ucla_uid?: string; email: string }[]>(
        `/api/applications/existing?cycle_id=${encodeURIComponent(cycleId)}`,
      )
        .then((data) => setExistingApplicants(data))
        .catch((err) => console.error('Failed to load existing applicants', err))
    }
  }, [isOpen, cycleId])

  if (!isOpen) return null

  // Handle file select
  function handleFile(file: File) {
    setFileName(file.name)
    const reader = new FileReader()
    reader.onload = (e) => {
      const text = (e.target?.result as string) || ''
      const res = parseCsv(text)
      setParsedCsv(res)

      // Auto-match standard fields
      const initialMap: Record<string, string> = {}
      for (const field of STANDARD_FIELDS) {
        const matched = autoMatchHeader(field, res.headers)
        if (matched) {
          initialMap[field.key] = matched
        }
      }
      setColumnMapping(initialMap)

      // Auto-match questions
      const initialQMap: Record<string, string> = {}
      for (const q of questions) {
        const promptLower = q.prompt.toLowerCase()
        const matched = res.headers.find((h) => {
          const hl = h.toLowerCase()
          return hl.includes(promptLower.slice(0, 20)) || (q.key && hl.includes(q.key.toLowerCase()))
        })
        if (matched) {
          initialQMap[q.id] = matched
        }
      }
      setQuestionMapping(initialQMap)

      setStep(2)
    }
    reader.readAsText(file)
  }

  // Check which mandatory fields are mapped
  const missingRequiredMappings = STANDARD_FIELDS.filter(
    (f) => f.required && !columnMapping[f.key]
  )

  // Warned about, never blocking — these still import.
  const unmappedWarnings = STANDARD_FIELDS.filter(
    (f) => f.warnIfUnmapped && !columnMapping[f.key]
  )

  // Proceed from Step 2 to Step 3 (Dry run validation)
  function handleProceedToValidation() {
    if (!parsedCsv) return

    const existingUidMap = new Map<string, string>()
    const existingEmailMap = new Map<string, string>()
    for (const a of existingApplicants) {
      if (a.ucla_uid) existingUidMap.set(a.ucla_uid, a.id)
      if (a.email) existingEmailMap.set(a.email.toLowerCase(), a.id)
    }

    const seenUids = new Set<string>()
    const seenEmails = new Set<string>()

    const rows: ValidationRow[] = parsedCsv.rows.map((csvRow, idx) => {
      const errors: string[] = []
      const uid = (csvRow[columnMapping['ucla_uid']] || '').trim()
      const firstName = (csvRow[columnMapping['first_name']] || '').trim()
      const middleName = columnMapping['middle_name'] ? (csvRow[columnMapping['middle_name']] || '').trim() : undefined
      const lastName = (csvRow[columnMapping['last_name']] || '').trim()
      const email = (csvRow[columnMapping['email']] || '').trim().toLowerCase()
      const phone = columnMapping['phone'] ? (csvRow[columnMapping['phone']] || '').trim() : undefined
      const rawGradYear = (csvRow[columnMapping['grad_year']] || '').trim()
      const gradYear = parseInt(rawGradYear, 10)
      const majors = (csvRow[columnMapping['majors']] || '').trim()
      const minor = columnMapping['minor'] ? (csvRow[columnMapping['minor']] || '').trim() : undefined
      const rawGpa = columnMapping['gpa'] ? (csvRow[columnMapping['gpa']] || '').trim() : ''
      const parsedGpa = rawGpa ? parseFloat(rawGpa) : 4.0
      const gpa = isNaN(parsedGpa) ? 4.0 : parsedGpa
      const rawStanding = columnMapping['standing'] ? (csvRow[columnMapping['standing']] || '').trim().toLowerCase() : undefined
      const validStandings = ['freshman', 'sophomore', 'junior', 'senior']
      const standing = rawStanding && validStandings.includes(rawStanding) ? rawStanding : undefined

      const resumeUrl = (csvRow[columnMapping['resume_url']] || '').trim()
      const nameBlockedResumeUrl = (csvRow[columnMapping['name_blocked_resume_url']] || '').trim()
      const headshotUrl = columnMapping['headshot_url'] ? (csvRow[columnMapping['headshot_url']] || '').trim() : undefined

      // Validate required core fields
      // A blank UID is allowed (see warnIfUnmapped); a malformed one never is.
      if (uid && !/^[0-9]{9}$/.test(uid)) errors.push('UCLA UID must be exactly 9 digits')

      if (!firstName) errors.push('Missing first name')
      if (!lastName) errors.push('Missing last name')
      if (!email) errors.push('Missing email address')
      else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push('Invalid email format')

      if (isNaN(gradYear) || gradYear < 2000 || gradYear > 2100) errors.push('Invalid graduation year')
      if (!majors) errors.push('Missing major')

      if (rawGpa && (isNaN(parsedGpa) || parsedGpa < 0 || parsedGpa > 4.3)) {
        errors.push('GPA must be between 0.00 and 4.30')
      }

      // STRICT VALIDATION: Resume & Blind Resume are strictly required Google Drive links
      if (!resumeUrl) {
        errors.push('Resume link is required')
      } else if (!isValidDriveUrl(resumeUrl)) {
        errors.push('Resume must be a Google Drive link')
      }

      if (!nameBlockedResumeUrl) {
        errors.push('Name-blocked resume link is required')
      } else if (!isValidDriveUrl(nameBlockedResumeUrl)) {
        errors.push('Name-blocked resume must be a Google Drive link')
      }

      if (headshotUrl && !isValidDriveUrl(headshotUrl)) {
        errors.push('Headshot is not a valid Google Drive link')
      }

      // Check duplicates in spreadsheet batch
      if (uid && seenUids.has(uid)) {
        errors.push('Duplicate UID in this spreadsheet')
      }
      if (email && seenEmails.has(email)) {
        errors.push('Duplicate email in this spreadsheet')
      }
      if (uid) seenUids.add(uid)
      if (email) seenEmails.add(email)

      // Map question responses
      const responses: Record<string, string> = {}
      for (const [qId, header] of Object.entries(questionMapping)) {
        if (header && csvRow[header]) {
          responses[qId] = csvRow[header]
        }
      }

      // Determine status
      let status: ValidationRow['status'] = 'new'
      if (errors.length > 0) {
        status = 'invalid'
      } else {
        const isExisting = existingUidMap.has(uid) || existingEmailMap.has(email)
        if (isExisting) {
          status = overwrite ? 'overwrite' : 'skip'
        }
      }

      return {
        rowNumber: idx + 1,
        ucla_uid: uid,
        first_name: firstName,
        middle_name: middleName,
        last_name: lastName,
        email,
        phone,
        grad_year: isNaN(gradYear) ? 2028 : gradYear,
        standing: standing || undefined,
        majors,
        minor,
        gpa: isNaN(gpa) ? 4.0 : gpa,
        resume_url: resumeUrl,
        name_blocked_resume_url: nameBlockedResumeUrl,
        headshot_url: headshotUrl,
        responses,
        status,
        errors,
      }
    })

    setValidatedRows(rows)
    setStep(3)
  }

  // Execute import
  async function handleImport() {
    const importableRows: ApplicationImportRow[] = validatedRows
      .filter((r) => r.status === 'new' || r.status === 'overwrite')
      .map((r) => ({
        ucla_uid: r.ucla_uid,
        first_name: r.first_name,
        middle_name: r.middle_name || null,
        last_name: r.last_name,
        email: r.email,
        phone: r.phone || null,
        grad_year: r.grad_year,
        standing: r.standing,
        majors: r.majors,
        minor: r.minor || null,
        gpa: r.gpa,
        resume_url: r.resume_url,
        name_blocked_resume_url: r.name_blocked_resume_url,
        headshot_url: r.headshot_url || null,
        responses: Object.keys(r.responses).length > 0 ? r.responses : undefined,
      }))

    if (importableRows.length === 0) return

    setSubmitting(true)
    setSubmitError(null)

    try {
      const res = await importApplications({
        cycle_id: cycleId,
        overwrite,
        rows: importableRows,
      })
      setImportResult(res)
      setStep(4)
      onSuccess?.(res)
    } catch (err: any) {
      setSubmitError(err?.message || 'Import failed. Please try again.')
    } finally {
      setSubmitting(false)
    }
  }

  // Summary counts
  const totalCount = validatedRows.length
  const newCount = validatedRows.filter((r) => r.status === 'new').length
  const overwriteCount = validatedRows.filter((r) => r.status === 'overwrite').length
  const skipCount = validatedRows.filter((r) => r.status === 'skip').length
  const invalidCount = validatedRows.filter((r) => r.status === 'invalid').length
  const readyToImportCount = newCount + overwriteCount

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-2xl bg-white shadow-2xl ring-1 ring-slate-200">
        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-900">
              Import Applications from CSV
            </h2>
            <p className="text-xs text-slate-500">
              Target Cycle: <strong className="text-slate-700">{cycleName}</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <XIcon className="h-5 w-5" />
          </button>
        </div>

        {/* Step Indicator */}
        <div className="border-b border-slate-100 bg-slate-50/50 px-6 py-2.5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span className={step === 1 ? 'font-semibold text-bruin-700' : step > 1 ? 'text-slate-700' : ''}>
              1. Upload CSV
            </span>
            <span>&rarr;</span>
            <span className={step === 2 ? 'font-semibold text-bruin-700' : step > 2 ? 'text-slate-700' : ''}>
              2. Map Columns
            </span>
            <span>&rarr;</span>
            <span className={step === 3 ? 'font-semibold text-bruin-700' : step > 3 ? 'text-slate-700' : ''}>
              3. Validate & Preview
            </span>
            <span>&rarr;</span>
            <span className={step === 4 ? 'font-semibold text-bruin-700' : ''}>
              4. Results
            </span>
          </div>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* STEP 1: Upload CSV */}
          {step === 1 && (
            <div className="space-y-6">
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault()
                  if (e.dataTransfer.files?.[0]) handleFile(e.dataTransfer.files[0])
                }}
                onClick={() => fileInputRef.current?.click()}
                className="flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-300 p-10 text-center hover:border-bruin-500 hover:bg-bruin-50/30 transition-colors"
              >
                <div className="mb-3 rounded-full bg-bruin-100 p-3 text-bruin-700">
                  <svg className="h-8 w-8" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
                  </svg>
                </div>
                <p className="text-sm font-semibold text-slate-900">
                  Click to choose a CSV file or drag and drop here
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Accepts .csv and .tsv files exported from Google Sheets or Excel
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,.tsv,text/csv,text/tab-separated-values"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.[0]) handleFile(e.target.files[0])
                  }}
                />
              </div>

              <div className="rounded-xl bg-slate-50 p-4 text-xs text-slate-600 space-y-2 ring-1 ring-slate-200/80">
                <p className="font-semibold text-slate-800">File Ingestion Requirements:</p>
                <ul className="list-disc pl-5 space-y-1">
                  <li><strong>Mandatory Columns:</strong> 9-digit UCLA UID, First Name, Last Name, Email, Graduation Year, Major, and valid Google Drive links for both <strong>Resume</strong> and <strong>Name-Blocked Resume</strong>.</li>
                  <li><strong>Document Ingestion:</strong> Drive links will be automatically queued to background sync (<code>DOC_SYNC</code>) to download into Supabase storage.</li>
                  <li><strong>Essay Answers:</strong> Can be mapped directly to cycle questions in the next step.</li>
                </ul>
              </div>
            </div>
          )}

          {/* STEP 2: Column Mapping */}
          {step === 2 && parsedCsv && (
            <div className="space-y-6">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Candidate fields</h3>
                  <p className="text-xs text-slate-500">
                    Map spreadsheet columns from <strong>{fileName}</strong> ({parsedCsv.rows.length} rows detected)
                  </p>
                </div>
                {missingRequiredMappings.length > 0 && (
                  <span className="rounded-full bg-danger/10 px-2.5 py-0.5 text-xs font-semibold text-danger">
                    {missingRequiredMappings.length} required field(s) unmapped
                  </span>
                )}
                {missingRequiredMappings.length === 0 && unmappedWarnings.length > 0 && (
                  <span className="rounded-full bg-warning-bg px-2.5 py-0.5 text-xs font-semibold text-warning">
                    No {unmappedWarnings.map((f) => f.label).join(', ')} — these rows
                    won't link to an account
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {STANDARD_FIELDS.map((field) => {
                  const currentVal = columnMapping[field.key] || ''
                  return (
                    <div key={field.key} className="rounded-xl border border-slate-200 p-3 bg-slate-50/50 space-y-1">
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-semibold text-slate-800">
                          {field.label}{' '}
                          {field.required && <span className="text-danger">*</span>}
                        </label>
                        {field.required && currentVal && (
                          <span className="text-[10px] font-medium text-success flex items-center gap-0.5">
                            <CheckIcon className="h-3 w-3" /> Mapped
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500">{field.description}</p>
                      <select
                        value={currentVal}
                        onChange={(e) =>
                          setColumnMapping((prev) => ({ ...prev, [field.key]: e.target.value }))
                        }
                        className={`w-full rounded-lg border bg-white px-2.5 py-1.5 text-xs text-slate-800 shadow-sm focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500 ${
                          field.required && !currentVal ? 'border-warning/30 bg-warning-bg/30' : 'border-slate-300'
                        }`}
                      >
                        <option value="">-- {field.required ? 'Select column (Required)' : 'Do not import / Skip'} --</option>
                        {parsedCsv.headers.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </div>
                  )
                })}
              </div>

              {/* Cycle Questions Section */}
              {questions.length > 0 && (
                <div className="space-y-3 pt-4 border-t border-slate-200">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">Application Essay / Cycle Questions</h3>
                    <p className="text-xs text-slate-500">
                      Map responses to questions configured in the cycle designer (optional)
                    </p>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {questions.map((q) => (
                      <div key={q.id} className="rounded-xl border border-slate-200 p-3 bg-slate-50/50 space-y-1">
                        <label className="text-xs font-semibold text-slate-800 line-clamp-1" title={q.prompt}>
                          {q.position + 1}. {q.prompt}
                        </label>
                        <select
                          value={questionMapping[q.id] || ''}
                          onChange={(e) =>
                            setQuestionMapping((prev) => ({ ...prev, [q.id]: e.target.value }))
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 shadow-sm focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500"
                        >
                          <option value="">-- Do not import / Skip --</option>
                          {parsedCsv.headers.map((h) => (
                            <option key={h} value={h}>
                              {h}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Duplicate conflict handling */}
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2">
                <h4 className="text-xs font-bold text-slate-900">Duplicates</h4>
                <label className="flex items-start gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={overwrite}
                    onChange={(e) => setOverwrite(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-bruin-600 focus:ring-bruin-500"
                  />
                  <div className="text-xs">
                    <span className="font-semibold text-slate-800">
                      Overwrite existing applications
                    </span>
                    <p className="text-slate-500">
                      If unchecked, rows matching an existing UCLA UID or Email for this cycle are skipped. If checked, their application details and responses will be updated.
                    </p>
                  </div>
                </label>
              </div>
            </div>
          )}

          {/* STEP 3: Validate & Preview */}
          {step === 3 && (
            <div className="space-y-4">
              {/* Summary Stats */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center">
                <div className="rounded-xl bg-slate-100 p-3 ring-1 ring-slate-200">
                  <span className="text-lg font-bold text-slate-800">{totalCount}</span>
                  <p className="text-[11px] font-medium text-slate-500">Rows</p>
                </div>
                <div className="rounded-xl bg-success-bg p-3 ring-1 ring-success">
                  <span className="text-lg font-bold text-success-fg">{newCount}</span>
                  <p className="text-[11px] font-medium text-success">New</p>
                </div>
                <div className="rounded-xl bg-blue-50 p-3 ring-1 ring-blue-200">
                  <span className="text-lg font-bold text-blue-700">{overwriteCount}</span>
                  <p className="text-[11px] font-medium text-blue-600">Overwrite</p>
                </div>
                <div className="rounded-xl bg-warning-bg p-3 ring-1 ring-warning">
                  <span className="text-lg font-bold text-warning-fg">{skipCount}</span>
                  <p className="text-[11px] font-medium text-warning">Skip</p>
                </div>
                <div className="rounded-xl bg-danger-bg p-3 ring-1 ring-danger col-span-2 sm:col-span-1">
                  <span className="text-lg font-bold text-danger">{invalidCount}</span>
                  <p className="text-[11px] font-medium text-danger">Invalid / Error</p>
                </div>
              </div>

              {invalidCount > 0 && (
                <div className="rounded-xl border border-danger/30 bg-danger-bg/70 p-3 text-xs text-danger-fg">
                  <strong>Notice:</strong> {invalidCount} row(s) contain validation errors (e.g. missing resume or invalid UID) and will not be imported.
                </div>
              )}

              {/* Preview Table */}
              <div className="rounded-xl border border-slate-200 overflow-hidden">
                <div className="max-h-[350px] overflow-y-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-slate-100 text-slate-600 font-semibold border-b border-slate-200">
                      <tr>
                        <th className="py-2.5 px-3">#</th>
                        <th className="py-2.5 px-3">Status</th>
                        <th className="py-2.5 px-3">Candidate</th>
                        <th className="py-2.5 px-3">UID</th>
                        <th className="py-2.5 px-3">Email</th>
                        <th className="py-2.5 px-3">Major / Year</th>
                        <th className="py-2.5 px-3">Documents</th>
                        <th className="py-2.5 px-3">Notes / Errors</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-slate-700">
                      {validatedRows.slice(0, 50).map((row) => (
                        <tr key={row.rowNumber} className={row.status === 'invalid' ? 'bg-danger-bg/30' : ''}>
                          <td className="py-2 px-3 font-mono text-slate-400">{row.rowNumber}</td>
                          <td className="py-2 px-3">
                            {row.status === 'new' && (
                              <span className="rounded-md bg-success-bg px-2 py-0.5 font-semibold text-success-fg text-[10px]">
                                New
                              </span>
                            )}
                            {row.status === 'overwrite' && (
                              <span className="rounded-md bg-blue-100 px-2 py-0.5 font-semibold text-blue-800 text-[10px]">
                                Overwrite
                              </span>
                            )}
                            {row.status === 'skip' && (
                              <span className="rounded-md bg-warning-bg px-2 py-0.5 font-semibold text-warning-fg text-[10px]">
                                Skip
                              </span>
                            )}
                            {row.status === 'invalid' && (
                              <span className="rounded-md bg-danger-bg px-2 py-0.5 font-semibold text-danger text-[10px]">
                                Invalid
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 font-medium text-slate-900">
                            {row.first_name} {row.last_name}
                          </td>
                          <td className="py-2 px-3 font-mono">{row.ucla_uid || '—'}</td>
                          <td className="py-2 px-3 truncate max-w-[150px]">{row.email}</td>
                          <td className="py-2 px-3">
                            {row.majors} ('{String(row.grad_year).slice(-2)})
                          </td>
                          <td className="py-2 px-3 whitespace-nowrap">
                            <span className={row.resume_url ? 'text-success font-medium' : 'text-slate-300'}>
                              {row.resume_url ? 'Resume' : 'No resume'}
                            </span>
                            <span className="mx-1 text-slate-300">|</span>
                            <span className={row.name_blocked_resume_url ? 'text-success font-medium' : 'text-slate-300'}>
                              {row.name_blocked_resume_url ? 'Blind' : 'No blind'}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-danger text-[11px]">
                            {row.errors.join(', ')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {validatedRows.length > 50 && (
                  <div className="bg-slate-50 px-3 py-2 text-center text-xs text-slate-500 border-t border-slate-200">
                    Showing first 50 of {validatedRows.length} rows
                  </div>
                )}
              </div>

              {submitError && (
                <div className="rounded-xl border border-danger/30 bg-danger-bg p-3 text-xs text-danger font-medium">
                  {submitError}
                </div>
              )}
            </div>
          )}

          {/* STEP 4: Results */}
          {step === 4 && importResult && (
            <div className="space-y-6 text-center py-4">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-success-bg text-success">
                <CheckIcon className="h-8 w-8" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-slate-900">Import complete</h3>
                <p className="text-xs text-slate-500 mt-1">
                  Candidate applications and Drive documents were ingested into {cycleName}.
                </p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 max-w-lg mx-auto">
                <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
                  <span className="text-xl font-bold text-slate-900">{importResult.created}</span>
                  <p className="text-xs text-slate-500">Created</p>
                </div>
                <div className="rounded-xl bg-blue-50 p-3 ring-1 ring-blue-200">
                  <span className="text-xl font-bold text-blue-700">{importResult.updated}</span>
                  <p className="text-xs text-blue-600">Updated</p>
                </div>
                <div className="rounded-xl bg-warning-bg p-3 ring-1 ring-warning">
                  <span className="text-xl font-bold text-warning-fg">{importResult.skipped}</span>
                  <p className="text-xs text-warning">Skipped</p>
                </div>
                <div className="rounded-xl bg-success-bg p-3 ring-1 ring-success">
                  <span className="text-xl font-bold text-success-fg">{importResult.enqueued_documents}</span>
                  <p className="text-xs text-success">Docs queued</p>
                </div>
              </div>

              {importResult.errors && importResult.errors.length > 0 && (
                <div className="text-left rounded-xl border border-danger/30 bg-danger-bg p-4 space-y-2 max-w-xl mx-auto">
                  <h4 className="text-xs font-bold text-danger">Server Warnings ({importResult.errors.length})</h4>
                  <ul className="text-xs text-danger-fg list-disc pl-5 space-y-1">
                    {importResult.errors.map((err, i) => (
                      <li key={i}>
                        Row {err.row}: {err.message} {err.ucla_uid ? `(${err.ucla_uid})` : ''}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/50 px-6 py-4">
          <div>
            {step === 2 && (
              <Button variant="secondary" size="sm" onClick={() => setStep(1)}>
                &larr; Choose Different File
              </Button>
            )}
            {step === 3 && (
              <Button variant="secondary" size="sm" onClick={() => setStep(2)}>
                &larr; Back to Mapping
              </Button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {step === 1 && (
              <Button variant="secondary" size="sm" onClick={onClose}>
                Cancel
              </Button>
            )}

            {step === 2 && (
              <>
                <Button variant="secondary" size="sm" onClick={onClose}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={missingRequiredMappings.length > 0}
                  onClick={handleProceedToValidation}
                >
                  Preview & Validate &rarr;
                </Button>
              </>
            )}

            {step === 3 && (
              <>
                <Button variant="secondary" size="sm" onClick={onClose} disabled={submitting}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={readyToImportCount === 0 || submitting}
                  onClick={handleImport}
                >
                  {submitting ? (
                    <Spinner label="Importing..." />
                  ) : (
                    `Import ${readyToImportCount} Candidate${readyToImportCount === 1 ? '' : 's'}`
                  )}
                </Button>
              </>
            )}

            {step === 4 && (
              <Button variant="primary" size="sm" onClick={onClose}>
                Done
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
