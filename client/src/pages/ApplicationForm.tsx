import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuthedSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import {
  createApplication,
  getMyApplication,
  getQuestions,
  updateApplication,
  type ApplicationSubmissionPayload,
  type Question,
} from '../api/applications'
import { uploadApplicationDocument } from '../lib/documents'
import { UCLA_MAJORS, UCLA_MINORS } from '../lib/uclaData'
import { useAsync } from '../components/useAsync'
import { Card, EmptyState, SectionHeading, Skeleton } from '../components/ui'
import { CheckIcon } from '../components/icons'
import {
  FIRST_GEN_LABELS,
  GENDER_LABELS,
  HEAR_ABOUT_LABELS,
  RACE_LABELS,
  SCHOOL_LABELS,
  STANDING_LABELS,
  type Application,
  type DocumentKind,
  type DocumentSyncStatus,
  type FirstGen,
  type Gender,
  type HearAbout,
  type RaceEthnicity,
  type School,
  type Standing,
} from '../types'
import { analytics } from '../lib/analytics'

const HEAR_ABOUT_OPTIONS = (Object.keys(HEAR_ABOUT_LABELS) as HearAbout[]).map((value) => ({
  value,
  label: HEAR_ABOUT_LABELS[value],
}))

const RACE_OPTIONS = (Object.keys(RACE_LABELS) as RaceEthnicity[]).map((value) => ({
  value,
  label: RACE_LABELS[value],
}))

/*
 * Graduation-year window, anchored to the current year rather than written down.
 *
 * These bounds used to be `min={2024} max={2032}` — literal years chosen when
 * the form was built. By 2026 the floor was offering a graduation year two
 * years in the past, and the ceiling was set to start rejecting real transfer
 * and 5th-year applicants. A relative window cannot rot the same way.
 *
 * +6 covers transfers and 5th years; the default of +4 is the common case.
 * Deliberately wider than the app needs — the server is the real constraint
 * (`grad_year` is validated 2000–2100 in server/src/types.ts) and the form has
 * no business being stricter than it without a reason.
 */
const CURRENT_YEAR = new Date().getFullYear()
const MIN_GRAD_YEAR = CURRENT_YEAR
const MAX_GRAD_YEAR = CURRENT_YEAR + 6
const DEFAULT_GRAD_YEAR = CURRENT_YEAR + 4

const initialFormState = {
  first_name: '',
  middle_name: '',
  last_name: '',
  email: '',
  phone: '',
  grad_year: DEFAULT_GRAD_YEAR,
  standing: '' as Standing | '',
  primary_major: '',
  secondary_major: '',
  majors: '',
  minor: '',
  gpa: 0,
  hear_about: [] as HearAbout[],
  additional_comments: '',
  resume_filename: '',
  resume_storage_path: '',
  resume_preview_url: '',
  resume_byte_size: 0,
  name_blocked_resume_filename: '',
  name_blocked_resume_storage_path: '',
  name_blocked_resume_preview_url: '',
  name_blocked_resume_byte_size: 0,
  headshot_filename: '',
  headshot_storage_path: '',
  headshot_preview_url: '',
  headshot_byte_size: 0,
  gender: 'undisclosed' as Gender,
  race_ethnicity: ['undisclosed'] as RaceEthnicity[],
  first_gen: 'undisclosed' as FirstGen,
  school: 'letters_science' as School,
}

type FormState = typeof initialFormState

const STEPS = [
  { id: 1, title: 'Background & Academics', desc: 'Personal & UCLA details' },
  { id: 2, title: 'Written Responses', desc: 'Dynamic cycle essays' },
  { id: 3, title: 'Document Uploads', desc: 'Resumes & headshot' },
  { id: 4, title: 'Review & Submit', desc: 'Demographics & confirmation' },
]

export function countWords(text: string): number {
  const cleaned = text.normalize('NFC').replace(/[\u200B-\u200D\uFEFF]/g, '')
  return (cleaned.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) ?? []).length
}

/**
 * What to tell an applicant about a document on their submitted application.
 *
 * An application that arrived through the Google Form has its files copied out
 * of Drive in the background, so between submitting and the import finishing the
 * row exists with no bytes behind it. Reporting the filename there would claim
 * more than is true; reporting nothing would look like it went missing.
 */
function documentStatusLabel(
  status: DocumentSyncStatus | undefined,
  filename: string | undefined,
): string {
  if (status === 'pending') return 'Importing from your application form…'
  if (status === 'failed') return 'Could not be imported — please contact us'
  return filename || 'Uploaded'
}

export default function ApplicationForm() {
  const { user } = useAuthedSession()
  const { cycle, loading: cycleLoading } = useCycle()
  const navigate = useNavigate()

  const { data: existingApp, loading: appLoading } = useAsync<Application | null>(
    () => getMyApplication(cycle?.id),
    [user.id, cycle?.id],
  )

  const { data: dynamicQuestions, loading: questionsLoading } = useAsync<Question[]>(
    () => (cycle?.id ? getQuestions(cycle.id) : Promise.resolve([])),
    [cycle?.id],
  )

  const effectiveQuestions: Question[] = useMemo(() => {
    if (dynamicQuestions && dynamicQuestions.length > 0) return dynamicQuestions
    return [
      {
        id: 'why_tbg',
        cycle_id: cycle?.id ?? '',
        key: 'why_tbg',
        position: 1,
        prompt: 'Why The Bruin Group?',
        help_text: '150–250 words',
        is_scored: true,
        is_required: true,
        word_limit: 250, type: 'text', options: [],
      },
      {
        id: 'why_consulting',
        cycle_id: cycle?.id ?? '',
        key: 'why_consulting',
        position: 2,
        prompt: 'Why Consulting?',
        help_text: '150–250 words',
        is_scored: true,
        is_required: true,
        word_limit: 250, type: 'text', options: [],
      },
    ]
  }, [dynamicQuestions, cycle?.id])

  const [currentStep, setCurrentStep] = useState(1)
  const [form, setForm] = useState<FormState>(initialFormState)
  const [responses, setResponses] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)
  const [uploadingKind, setUploadingKind] = useState<DocumentKind | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [lastSaved, setLastSaved] = useState<Date | null>(null)
  const [restoredDraft, setRestoredDraft] = useState(false)
  const [reviewConfirmed, setReviewConfirmed] = useState(false)

  const draftKey = useMemo(() => {
    return cycle?.id ? `tbg_app_draft_${user.id}_${cycle.id}` : null
  }, [user.id, cycle?.id])

  const isPastDeadline = cycle ? new Date() >= new Date(cycle.applications_close_at) : false
  const editing = Boolean(existingApp)

  // Pre-fill existing submission or load local draft
  useEffect(() => {
    if (existingApp) {
      const rawMajors = existingApp.majors ?? existingApp.major ?? ''
      const parts = rawMajors.split(',').map((s) => s.trim()).filter(Boolean)
      const primary = parts[0] || ''
      const secondary = parts[1] || ''

      setForm({
        first_name: existingApp.first_name ?? '',
        middle_name: existingApp.middle_name ?? '',
        last_name: existingApp.last_name ?? '',
        email: existingApp.email ?? '',
        phone: existingApp.phone ?? '',
        grad_year: existingApp.grad_year ?? DEFAULT_GRAD_YEAR,
        standing: existingApp.standing ?? '',
        primary_major: primary,
        secondary_major: secondary,
        majors: rawMajors,
        minor: existingApp.minor ?? '',
        gpa: existingApp.gpa ?? 0,
        hear_about: existingApp.hear_about ?? [],
        additional_comments: existingApp.additional_comments ?? '',
        resume_filename: existingApp.resume_filename ?? '',
        resume_storage_path: existingApp.resume_url ?? '',
        resume_preview_url: existingApp.resume_url ?? '',
        resume_byte_size: 0,
        name_blocked_resume_filename: existingApp.name_blocked_resume_filename ?? '',
        name_blocked_resume_storage_path: existingApp.name_blocked_resume_url ?? '',
        name_blocked_resume_preview_url: existingApp.name_blocked_resume_url ?? '',
        name_blocked_resume_byte_size: 0,
        headshot_filename: existingApp.headshot_filename ?? '',
        headshot_storage_path: existingApp.headshot_url ?? '',
        headshot_preview_url: '',
        headshot_byte_size: 0,
        gender: existingApp.demographics?.gender ?? 'undisclosed',
        race_ethnicity: existingApp.demographics?.race_ethnicity ?? ['undisclosed'],
        first_gen: existingApp.demographics?.first_gen ?? 'undisclosed',
        school: existingApp.demographics?.school ?? 'letters_science',
      })

      const respMap: Record<string, string> = {}
      for (const r of existingApp.responses) {
        if (r.prompt_id) respMap[r.prompt_id] = r.answer
      }
      setResponses(respMap)
    } else if (draftKey) {
      try {
        const raw = localStorage.getItem(draftKey)
        if (raw) {
          const parsed = JSON.parse(raw)
          if (parsed.form) setForm((prev) => ({ ...prev, ...parsed.form }))
          if (parsed.responses) setResponses(parsed.responses)
          if (parsed.currentStep) setCurrentStep(parsed.currentStep)
          setRestoredDraft(true)
        }
      } catch (err) {
        console.warn('Failed to restore draft:', err)
      }
    }
  }, [existingApp, draftKey])

  // Debounced auto-save to localStorage
  const saveTimeoutRef = useRef<number | null>(null)
  useEffect(() => {
    if (editing || !draftKey || isPastDeadline) return

    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current)
    saveTimeoutRef.current = window.setTimeout(() => {
      try {
        localStorage.setItem(
          draftKey,
          JSON.stringify({
            form,
            responses,
            currentStep,
            savedAt: new Date().toISOString(),
          }),
        )
        setLastSaved(new Date())
      } catch (err) {
        console.warn('Draft auto-save error:', err)
      }
    }, 800)

    return () => {
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current)
    }
  }, [form, responses, currentStep, draftKey, editing, isPastDeadline])

  // Prevent accidental navigation if the form is in progress but not submitted
  useEffect(() => {
    if (submitting || isPastDeadline || editing) return
    const hasFormChanges = JSON.stringify(form) !== JSON.stringify(initialFormState)
    const isDirty = currentStep > 1 || hasFormChanges || Object.values(responses).some(r => r.length > 0)
    
    if (!isDirty) return

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = 'You have an unsubmitted application draft. Are you sure you want to leave?'
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [submitting, isPastDeadline, editing, currentStep, responses, form])

  const isHsGpa = cycle?.season === 'fall' && form.standing === 'freshman'

  function updateField<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  function updatePrimaryMajor(major: string) {
    setForm((prev) => {
      const combined =
        prev.secondary_major && prev.secondary_major !== 'None'
          ? `${major}, ${prev.secondary_major}`
          : major
      return {
        ...prev,
        primary_major: major,
        majors: combined,
      }
    })
  }

  function updateSecondaryMajor(secMajor: string) {
    setForm((prev) => {
      const val = secMajor === 'None' ? '' : secMajor
      const combined = val ? `${prev.primary_major || ''}, ${val}` : prev.primary_major || ''
      return {
        ...prev,
        secondary_major: val,
        majors: combined,
      }
    })
  }

  function updateResponse(questionId: string, answer: string) {
    setResponses((prev) => ({ ...prev, [questionId]: answer }))
  }

  async function handleFileUpload(kind: DocumentKind, file: File) {
    setError(null)
    setUploadingKind(kind)
    try {
      // No application yet: the Worker puts the file in the applicant's own folder.
      const res = await uploadApplicationDocument(existingApp?.id ?? null, kind, file)
      if (kind === 'resume') {
        setForm((prev) => ({
          ...prev,
          resume_filename: res.filename,
          resume_storage_path: res.storage_path,
          resume_preview_url: res.preview_url,
          resume_byte_size: res.byte_size,
        }))
      } else if (kind === 'name_blocked_resume') {
        setForm((prev) => ({
          ...prev,
          name_blocked_resume_filename: res.filename,
          name_blocked_resume_storage_path: res.storage_path,
          name_blocked_resume_preview_url: res.preview_url,
          name_blocked_resume_byte_size: res.byte_size,
        }))
      } else if (kind === 'headshot') {
        setForm((prev) => ({
          ...prev,
          headshot_filename: res.filename,
          headshot_storage_path: res.storage_path,
          headshot_preview_url: res.preview_url,
          headshot_byte_size: res.byte_size,
        }))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'File upload failed.')
    } finally {
      setUploadingKind(null)
    }
  }

  // Step validation rules
  const step1Valid = useMemo(() => {
    const hasMajor = Boolean(form.primary_major.trim()) || Boolean(form.majors.trim())
    return (
      Boolean(form.first_name.trim()) &&
      Boolean(form.last_name.trim()) &&
      Boolean(form.email.trim()) &&
      Boolean(form.phone.trim()) &&
      Boolean(form.grad_year) &&
      Boolean(form.standing) &&
      hasMajor &&
      form.gpa > 0 &&
      form.gpa <= 4.3
    )
  }, [form])

  const step2Valid = useMemo(() => {
    return effectiveQuestions.every((q) => {
      const answer = responses[q.id] ?? responses[q.key] ?? ''
      const words = countWords(answer)
      const maxLimit = q.word_limit || 250
      if (q.is_required) {
        return words >= 1 && words <= maxLimit
      }
      return words <= maxLimit
    })
  }, [effectiveQuestions, responses])

  const step3Valid = useMemo(() => {
    return (
      Boolean(form.resume_filename.trim()) &&
      Boolean(form.name_blocked_resume_filename.trim()) &&
      Boolean(form.headshot_filename.trim())
    )
  }, [form])

  const allStepsValid = step1Valid && step2Valid && step3Valid

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    setError(null)

    if (!cycle?.id) {
      setError('No active cycle found. Please contact ATS support.')
      return
    }

    if (!allStepsValid) {
      setError('Please resolve all validation errors on previous steps before submitting.')
      return
    }

    setSubmitting(true)
    try {
      const submissionResponses = effectiveQuestions.map((q) => ({
        prompt_id: q.id,
        prompt: q.prompt,
        answer: responses[q.id] ?? responses[q.key] ?? '',
      }))

      const payload: ApplicationSubmissionPayload = {
        cycle_id: cycle.id,
        applicant_id: user.id,
        first_name: form.first_name,
        middle_name: form.middle_name || undefined,
        last_name: form.last_name,
        email: form.email,
        phone: form.phone || undefined,
        grad_year: form.grad_year,
        standing: form.standing as Standing,
        majors: form.majors.trim() || form.primary_major.trim(),
        minor: form.minor && form.minor !== 'None' ? form.minor.trim() : undefined,
        gpa: Number(form.gpa.toFixed(2)),
        gpa_type: isHsGpa ? 'high_school' : 'college',
        hear_about: form.hear_about,
        additional_comments: form.additional_comments || undefined,
        responses: submissionResponses,
        resume_filename: form.resume_filename,
        resume_url: form.resume_storage_path || undefined,
        resume_byte_size: form.resume_byte_size || undefined,
        name_blocked_resume_filename: form.name_blocked_resume_filename,
        name_blocked_resume_url: form.name_blocked_resume_storage_path || undefined,
        name_blocked_resume_byte_size: form.name_blocked_resume_byte_size || undefined,
        headshot_filename: form.headshot_filename,
        headshot_url: form.headshot_storage_path || undefined,
        headshot_byte_size: form.headshot_byte_size || undefined,
        demographics: {
          gender: form.gender,
          race_ethnicity: form.race_ethnicity,
          first_gen: form.first_gen,
          school: form.school,
        },
      }

      if (existingApp) {
        await updateApplication(existingApp.id, payload)
      } else {
        await createApplication(payload)
      }

      if (draftKey) {
        localStorage.removeItem(draftKey)
      }

      analytics.submitApplication({ grad_year: form.grad_year })
      navigate('/progress')
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? `Could not save your application: ${err.message}`
          : 'Could not save your application. Check your connection and try again.',
      )
    } finally {
      setSubmitting(false)
    }
  }

  if (appLoading || cycleLoading || questionsLoading) {
    return (
      <div className="space-y-6" aria-busy="true">
        {/* The skeletons are aria-hidden; keep the announcement Spinner gave. */}
        <p role="status" className="sr-only">
          Loading application record
        </p>
        <Skeleton className="h-10 w-1/3" />
        <Card className="px-6 py-6 space-y-6">
          <Skeleton className="h-6 w-1/4" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <div className="grid grid-cols-2 gap-4">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        </Card>
      </div>
    )
  }

  if (!existingApp && isPastDeadline) {
    return (
      <Card>
        <EmptyState
          title="Applications are closed"
          hint={
            cycle
              ? `The deadline to apply was ${new Date(cycle.applications_close_at).toLocaleDateString()}.`
              : 'The deadline to apply has passed.'
          }
        />
      </Card>
    )
  }

  // Submitted & Past Deadline -> Read-Only Summary
  if (existingApp && isPastDeadline) {
    return (
      <div className="space-y-6">
        <SectionHeading
          title="Your application"
          subtitle="The deadline has passed — your submission is now read-only."
        />

        <Card className="space-y-6 px-6 py-6">
          <p className="text-sm text-slate-600">
            Thanks for submitting your application. We will notify you when your status changes.
          </p>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Name</p>
              <p className="mt-1 text-sm text-slate-700">{existingApp.full_name}</p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Email</p>
              <p className="mt-1 text-sm text-slate-700">{existingApp.email}</p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Years at UCLA (Standing)</p>
              <p className="mt-1 text-sm text-slate-700">
                {existingApp.standing ? STANDING_LABELS[existingApp.standing] : '—'}
              </p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Graduation year</p>
              <p className="mt-1 text-sm text-slate-700">{existingApp.grad_year}</p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Major(s)</p>
              <p className="mt-1 text-sm text-slate-700">{existingApp.majors ?? existingApp.major}</p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Minor(s)</p>
              <p className="mt-1 text-sm text-slate-700">{existingApp.minor || 'None'}</p>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Resume</p>
              <p className="mt-1 text-sm text-slate-700">
                {documentStatusLabel(existingApp.resume_sync_status, existingApp.resume_filename)}
              </p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Name-blocked resume</p>
              <p className="mt-1 text-sm text-slate-700">
                {documentStatusLabel(
                  existingApp.name_blocked_resume_sync_status,
                  existingApp.name_blocked_resume_filename,
                )}
              </p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Headshot</p>
              <p className="mt-1 text-sm text-slate-700">{existingApp.headshot_filename ?? 'Uploaded'}</p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Phone</p>
              <p className="mt-1 text-sm text-slate-700">{existingApp.phone ?? 'Not provided'}</p>
            </div>
          </div>

          <div className="space-y-4">
            {existingApp.responses.map((resp, i) => (
              <div key={resp.prompt_id || i}>
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  {resp.prompt || `Written Response ${i + 1}`}
                </p>
                <p className="mt-1 text-sm text-slate-700 whitespace-pre-wrap">
                  {resp.answer || 'Not provided'}
                </p>
              </div>
            ))}
          </div>
        </Card>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <SectionHeading
          title={editing ? 'Edit your application' : 'Submit your application'}
          subtitle={
            editing
              ? 'Update any field and save your changes before the deadline.'
              : 'Complete the 4 steps below to apply to The Bruin Group.'
          }
        />
        {lastSaved && !editing && (
          <span className="text-xs font-medium text-slate-400 bg-slate-100 px-3 py-1.5 rounded-full">
            Draft saved {lastSaved.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </span>
        )}
      </div>

      {restoredDraft && !editing && (
        <div className="flex items-center justify-between rounded-xl bg-bruin-50 border border-bruin-200 px-4 py-3 text-xs text-bruin-900">
          <span>We restored your previous draft so you can pick up where you left off.</span>
          <button
            type="button"
            onClick={() => {
              if (draftKey) localStorage.removeItem(draftKey)
              setForm(initialFormState)
              setResponses({})
              setCurrentStep(1)
              setRestoredDraft(false)
            }}
            className="font-semibold text-bruin-700 hover:underline"
          >
            Start Fresh
          </button>
        </div>
      )}

      {/* Stepper Navigation */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {STEPS.map((step) => {
          const isCompleted =
            step.id === 1 ? step1Valid : step.id === 2 ? step2Valid : step.id === 3 ? step3Valid : false
          const isCurrent = currentStep === step.id

          return (
            <button
              key={step.id}
              type="button"
              onClick={() => {
                if (step.id < currentStep || isCompleted || currentStep === step.id) {
                  setCurrentStep(step.id)
                }
              }}
              className={`flex items-center gap-3 rounded-xl border p-3 text-left transition-all ${
                isCurrent
                  ? 'border-bruin-600 bg-bruin-50/60 ring-2 ring-bruin-500/20'
                  : isCompleted
                    ? 'border-success/30 bg-success-bg/40 hover:bg-success-bg/80 cursor-pointer'
                    : 'border-slate-200 bg-white opacity-70 cursor-not-allowed'
              }`}
            >
              <div
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold ${
                  isCurrent
                    ? 'bg-bruin-600 text-white shadow-xs'
                    : isCompleted
                      ? 'bg-success text-white'
                      : 'bg-slate-100 text-slate-500'
                }`}
              >
                {isCompleted && !isCurrent ? <CheckIcon className="h-4 w-4" /> : step.id}
              </div>
              <div className="min-w-0 flex-1">
                <p className={`text-xs font-semibold truncate ${isCurrent ? 'text-bruin-900' : 'text-slate-700'}`}>
                  {step.title}
                </p>
                <p className="text-[11px] text-slate-400 truncate">{step.desc}</p>
              </div>
            </button>
          )
        })}
      </div>

      <Card className="px-6 py-6">
        <form
          onSubmit={handleSubmit}
          aria-busy={submitting}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
              e.preventDefault()
            }
          }}
          className="space-y-6"
        >
          {/* STEP 1: Background & Academics */}
          {currentStep === 1 && (
            <div className="space-y-6">
              <div className="border-b border-slate-100 pb-3">
                <h3 className="text-base font-semibold text-slate-900">Step 1: Background & Academics</h3>
                <p className="text-xs text-slate-500">Provide your personal contact information and UCLA academic details.</p>
              </div>

              <div className="grid gap-4 sm:grid-cols-3">
                <label className="space-y-1 text-sm font-medium text-slate-700">
                  First name *
                  <input
                    required
                    value={form.first_name}
                    onChange={(e) => updateField('first_name', e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
                  />
                </label>
                <label className="space-y-1 text-sm font-medium text-slate-700">
                  Middle name <span className="font-normal text-slate-400">(optional)</span>
                  <input
                    value={form.middle_name}
                    onChange={(e) => updateField('middle_name', e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
                  />
                </label>
                <label className="space-y-1 text-sm font-medium text-slate-700">
                  Last name *
                  <input
                    required
                    value={form.last_name}
                    onChange={(e) => updateField('last_name', e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
                  />
                </label>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <label className="space-y-1 text-sm font-medium text-slate-700">
                  Email address *
                  <input
                    required
                    type="email"
                    value={form.email}
                    onChange={(e) => updateField('email', e.target.value)}
                    placeholder="you@ucla.edu"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
                  />
                </label>
                <label className="space-y-1 text-sm font-medium text-slate-700">
                  Phone number *
                  <input
                    required
                    value={form.phone}
                    onChange={(e) => updateField('phone', e.target.value)}
                    placeholder="(310) 555-0100"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
                  />
                </label>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <label className="space-y-1 text-sm font-medium text-slate-700">
                  How Many Years Have You Attended UCLA? *
                  <select
                    required
                    value={form.standing}
                    onChange={(e) => updateField('standing', e.target.value as Standing)}
                    disabled={editing}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
                  >
                    <option value="" disabled>
                      Select years attended…
                    </option>
                    {(Object.keys(STANDING_LABELS) as Standing[]).map((val) => (
                      <option key={val} value={val}>
                        {STANDING_LABELS[val]}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs font-normal text-slate-400">
                    {editing
                      ? 'Locked after submission — contact an admin if this needs to change.'
                      : 'Based on how many completed academic years you have attended UCLA.'}
                  </p>
                </label>

                <label className="space-y-1 text-sm font-medium text-slate-700">
                  Expected Graduation Year *
                  <input
                    required
                    type="number"
                    min={MIN_GRAD_YEAR}
                    max={MAX_GRAD_YEAR}
                    value={form.grad_year}
                    onChange={(e) => updateField('grad_year', Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
                  />
                </label>
              </div>

              {/* Major(s) & Minor(s) UCLA Standard Dropdowns */}
              <div className="grid gap-4 sm:grid-cols-3">
                <label className="space-y-1 text-sm font-medium text-slate-700">
                  Primary Major / Pre-major *
                  <select
                    required
                    value={form.primary_major}
                    onChange={(e) => updatePrimaryMajor(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
                  >
                    <option value="" disabled>
                      Select UCLA Major…
                    </option>
                    {UCLA_MAJORS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1 text-sm font-medium text-slate-700">
                  Double Major <span className="font-normal text-slate-400">(optional)</span>
                  <select
                    value={form.secondary_major}
                    onChange={(e) => updateSecondaryMajor(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
                  >
                    <option value="None">None (Single Major)</option>
                    {UCLA_MAJORS.map((m) => (
                      <option key={`double-${m}`} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1 text-sm font-medium text-slate-700">
                  Minor <span className="font-normal text-slate-400">(optional)</span>
                  <select
                    value={form.minor}
                    onChange={(e) => updateField('minor', e.target.value === 'None' ? '' : e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
                  >
                    <option value="None">None (No Minor)</option>
                    {UCLA_MINORS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <label className="space-y-1 text-sm font-medium text-slate-700">
                  {isHsGpa ? 'High school GPA *' : 'Cumulative college GPA *'}
                  <input
                    required
                    type="number"
                    step="0.01"
                    min="0"
                    max="4.3"
                    value={form.gpa || ''}
                    onChange={(e) => updateField('gpa', Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
                  />
                  <p className="text-xs font-normal text-slate-400">
                    {isHsGpa ? 'Freshmen applying in Fall report HS GPA' : 'Overall cumulative UCLA GPA'}
                  </p>
                </label>
              </div>

              <div className="space-y-2 text-sm font-medium text-slate-700">
                <span>How did you hear about The Bruin Group?</span>
                <div className="grid gap-2 rounded-lg border border-slate-200 bg-slate-50/70 p-4 sm:grid-cols-3">
                  {HEAR_ABOUT_OPTIONS.map((opt) => (
                    <label key={opt.value} className="flex items-center gap-2 text-xs text-slate-700">
                      <input
                        type="checkbox"
                        value={opt.value}
                        checked={form.hear_about.includes(opt.value)}
                        onChange={(e) => {
                          const checked = e.target.checked
                          setForm((prev) => ({
                            ...prev,
                            hear_about: checked
                              ? [...prev.hear_about, opt.value]
                              : prev.hear_about.filter((item) => item !== opt.value),
                          }))
                        }}
                        className="h-4 w-4 rounded border-slate-300 text-bruin-600 focus:ring-bruin-500"
                      />
                      {opt.label}
                    </label>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: Written Responses */}
          {currentStep === 2 && (
            <div className="space-y-6">
              <div className="border-b border-slate-100 pb-3">
                <h3 className="text-base font-semibold text-slate-900">Step 2: Written responses</h3>
                <p className="text-xs text-slate-500">Stay within each prompt's word limit.</p>
              </div>

              {effectiveQuestions.map((q) => {
                const answer = responses[q.id] ?? responses[q.key] ?? ''
                const words = countWords(answer)
                const maxWords = q.word_limit || 250
                const isOver = words > maxWords

                return (
                  <label key={q.id} className="block space-y-1 text-sm font-medium text-slate-700">
                    <div className="flex items-baseline justify-between">
                      <span>
                        {q.prompt}
                        {q.is_required ? (
                          <span className="ml-1 text-danger">*</span>
                        ) : (
                          <span className="ml-1 text-xs font-normal text-slate-400">(optional)</span>
                        )}
                      </span>
                      <span className={`text-xs font-mono ${isOver ? 'text-danger font-bold' : 'text-slate-400'}`}>
                        {words} / {maxWords} words{isOver ? ' · OVER LIMIT' : ''}
                      </span>
                    </div>
                    {q.help_text && <p className="text-xs text-slate-500">{q.help_text}</p>}
                    <textarea
                      value={answer}
                      onChange={(e) => updateResponse(q.id, e.target.value)}
                      rows={6}
                      maxLength={6000}
                      className={`w-full rounded-lg border px-3 py-2 text-sm outline-none transition ${
                        isOver
                          ? 'border-danger/30 bg-danger-bg/20 focus:ring-1 focus:ring-danger'
                          : 'border-slate-300 focus:ring-1 focus:ring-bruin-500'
                      }`}
                    />
                  </label>
                )
              })}
            </div>
          )}

          {/* STEP 3: Document Uploads */}
          {currentStep === 3 && (
            <div className="space-y-6">
              <div className="border-b border-slate-100 pb-3">
                <h3 className="text-base font-semibold text-slate-900">Step 3: Document Uploads</h3>
                <p className="text-xs text-slate-500">
                  Upload your standard resume, name-blind resume for Round 1 reviews, and headshot.
                </p>
              </div>

              <div className="grid gap-6 sm:grid-cols-3">
                {/* 1. Standard Resume */}
                <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 flex flex-col justify-between">
                  <div className="space-y-1">
                    <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">Resume (PDF) *</span>
                    <p className="text-[11px] text-slate-400">Standard 1-page PDF resume with full details.</p>
                  </div>
                  <div className="mt-4 space-y-2">
                    {form.resume_filename ? (
                      <div className="rounded-lg bg-white border border-slate-200 p-2.5 text-xs flex items-center justify-between">
                        <span className="font-medium text-slate-800 truncate max-w-[140px]">{form.resume_filename}</span>
                        <span className="text-[10px] text-success font-bold uppercase">Ready</span>
                      </div>
                    ) : null}
                    <label className="flex cursor-pointer items-center justify-center rounded-lg bg-bruin-800 px-3 py-2 text-xs font-semibold text-white shadow-xs hover:bg-bruin-900 transition">
                      {uploadingKind === 'resume' ? 'Uploading…' : form.resume_filename ? 'Replace Resume' : 'Choose PDF'}
                      <input
                        type="file"
                        accept="application/pdf"
                        disabled={uploadingKind === 'resume'}
                        className="sr-only"
                        onChange={(e) => {
                          const file = e.target.files?.[0]
                          if (file) handleFileUpload('resume', file)
                        }}
                      />
                    </label>
                  </div>
                </div>

                {/* 2. Name-Blocked Resume */}
                <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 flex flex-col justify-between">
                  <div className="space-y-1">
                    <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                      Name-Blocked Resume *
                    </span>
                    <p className="text-[11px] text-slate-400">
                      PDF with name, email, and phone blacked out for blind Round 1 grading.
                    </p>
                  </div>
                  <div className="mt-4 space-y-2">
                    {form.name_blocked_resume_filename ? (
                      <div className="rounded-lg bg-white border border-slate-200 p-2.5 text-xs flex items-center justify-between">
                        <span className="font-medium text-slate-800 truncate max-w-[140px]">
                          {form.name_blocked_resume_filename}
                        </span>
                        <span className="text-[10px] text-success font-bold uppercase">Ready</span>
                      </div>
                    ) : null}
                    <label className="flex cursor-pointer items-center justify-center rounded-lg bg-bruin-800 px-3 py-2 text-xs font-semibold text-white shadow-xs hover:bg-bruin-900 transition">
                      {uploadingKind === 'name_blocked_resume'
                        ? 'Uploading…'
                        : form.name_blocked_resume_filename
                          ? 'Replace File'
                          : 'Choose Blind PDF'}
                      <input
                        type="file"
                        accept="application/pdf"
                        disabled={uploadingKind === 'name_blocked_resume'}
                        className="sr-only"
                        onChange={(e) => {
                          const file = e.target.files?.[0]
                          if (file) handleFileUpload('name_blocked_resume', file)
                        }}
                      />
                    </label>
                  </div>
                </div>

                {/* 3. Professional Headshot */}
                <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 flex flex-col justify-between">
                  <div className="space-y-1">
                    <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">Headshot Photo *</span>
                    <p className="text-[11px] text-slate-400">Professional portrait photo (JPG, PNG, WEBP).</p>
                  </div>
                  <div className="mt-4 space-y-2">
                    {form.headshot_filename ? (
                      <div className="rounded-lg bg-white border border-slate-200 p-2.5 text-xs flex items-center justify-between">
                        <span className="font-medium text-slate-800 truncate max-w-[140px]">{form.headshot_filename}</span>
                        <span className="text-[10px] text-success font-bold uppercase">Ready</span>
                      </div>
                    ) : null}
                    <label className="flex cursor-pointer items-center justify-center rounded-lg bg-bruin-800 px-3 py-2 text-xs font-semibold text-white shadow-xs hover:bg-bruin-900 transition">
                      {uploadingKind === 'headshot' ? 'Uploading…' : form.headshot_filename ? 'Replace Photo' : 'Choose Photo'}
                      <input
                        type="file"
                        accept="image/*"
                        disabled={uploadingKind === 'headshot'}
                        className="sr-only"
                        onChange={(e) => {
                          const file = e.target.files?.[0]
                          if (file) handleFileUpload('headshot', file)
                        }}
                      />
                    </label>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* STEP 4: Review & Submit */}
          {currentStep === 4 && (
            <div className="space-y-6">
              <div className="border-b border-slate-100 pb-3">
                <h3 className="text-base font-semibold text-slate-900">Step 4: Review and submit</h3>
                <p className="text-xs text-slate-500">Check everything below before you submit.</p>
              </div>

              {/* Review Section 1: Academic & Contact Profile */}
              <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
                <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                    1. Academic & Personal Information
                  </h4>
                  <button
                    type="button"
                    onClick={() => setCurrentStep(1)}
                    className="text-xs font-semibold text-bruin-700 hover:text-bruin-900 hover:underline"
                  >
                    Edit Step 1 ↗
                  </button>
                </div>
                <div className="grid gap-3 text-xs sm:grid-cols-3">
                  <div>
                    <span className="text-slate-400 block text-[11px]">Full Name</span>
                    <span className="font-semibold text-slate-800">
                      {form.first_name} {form.middle_name ? `${form.middle_name} ` : ''}
                      {form.last_name}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[11px]">Email Address</span>
                    <span className="font-semibold text-slate-800">{form.email}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[11px]">Phone Number</span>
                    <span className="font-semibold text-slate-800">{form.phone || '—'}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[11px]">Years at UCLA</span>
                    <span className="font-semibold text-slate-800">
                      {form.standing ? STANDING_LABELS[form.standing] : '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[11px]">Graduation Year</span>
                    <span className="font-semibold text-slate-800">{form.grad_year}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[11px]">
                      {isHsGpa ? 'High School GPA' : 'College GPA'}
                    </span>
                    <span className="font-semibold text-slate-800">{form.gpa.toFixed(2)}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[11px]">Primary Major</span>
                    <span className="font-semibold text-slate-800">
                      {form.primary_major || form.majors || '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[11px]">Double Major</span>
                    <span className="font-semibold text-slate-800">
                      {form.secondary_major && form.secondary_major !== 'None'
                        ? form.secondary_major
                        : 'None'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[11px]">Minor</span>
                    <span className="font-semibold text-slate-800">
                      {form.minor && form.minor !== 'None' ? form.minor : 'None'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Review Section 2: Written Essays */}
              <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
                <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                    2. Written Essay Responses
                  </h4>
                  <button
                    type="button"
                    onClick={() => setCurrentStep(2)}
                    className="text-xs font-semibold text-bruin-700 hover:text-bruin-900 hover:underline"
                  >
                    Edit Step 2 ↗
                  </button>
                </div>
                <div className="space-y-4">
                  {effectiveQuestions.map((q, idx) => {
                    const answer = responses[q.id] ?? responses[q.key] ?? ''
                    const words = countWords(answer)
                    return (
                      <div key={q.id || idx} className="space-y-1.5 rounded-lg border border-slate-100 bg-slate-50/60 p-3.5">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-900">{q.prompt}</span>
                          <span className="text-[11px] font-mono text-slate-500 shrink-0">
                            {words} / {q.word_limit || 250} words
                          </span>
                        </div>
                        <p className="text-xs leading-relaxed text-slate-700 whitespace-pre-wrap">
                          {answer || <span className="italic text-slate-400">No response provided</span>}
                        </p>
                      </div>
                    )
                  })}
                </div>
              </div>

              {/* Review Section 3: Uploaded Documents */}
              <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
                <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                    3. Document Attachments
                  </h4>
                  <button
                    type="button"
                    onClick={() => setCurrentStep(3)}
                    className="text-xs font-semibold text-bruin-700 hover:text-bruin-900 hover:underline"
                  >
                    Edit Step 3 ↗
                  </button>
                </div>
                <div className="grid gap-3 text-xs sm:grid-cols-3">
                  <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 flex flex-col justify-between">
                    <div>
                      <span className="text-slate-400 block text-[10px] uppercase font-bold tracking-wider">
                        Standard Resume (PDF)
                      </span>
                      <p className="font-semibold text-slate-800 truncate mt-0.5">
                        {form.resume_filename || 'Missing'}
                      </p>
                    </div>
                    <span className="mt-2 inline-flex items-center text-[10px] font-bold text-success uppercase">
                      ✓ Attached
                    </span>
                  </div>

                  <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 flex flex-col justify-between">
                    <div>
                      <span className="text-slate-400 block text-[10px] uppercase font-bold tracking-wider">
                        Name-Blocked Resume
                      </span>
                      <p className="font-semibold text-slate-800 truncate mt-0.5">
                        {form.name_blocked_resume_filename || 'Missing'}
                      </p>
                    </div>
                    <span className="mt-2 inline-flex items-center text-[10px] font-bold text-success uppercase">
                      ✓ Attached
                    </span>
                  </div>

                  <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 flex flex-col justify-between">
                    <div>
                      <span className="text-slate-400 block text-[10px] uppercase font-bold tracking-wider">
                        Headshot Photo
                      </span>
                      <p className="font-semibold text-slate-800 truncate mt-0.5">
                        {form.headshot_filename || 'Missing'}
                      </p>
                    </div>
                    <span className="mt-2 inline-flex items-center text-[10px] font-bold text-success uppercase">
                      ✓ Attached
                    </span>
                  </div>
                </div>
              </div>

              {/* Review Section 4: Demographics & Comments */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-5 space-y-4">
                <div>
                  <h4 className="text-sm font-semibold text-slate-900">
                    Demographics <span className="font-normal text-slate-400">(optional)</span>
                  </h4>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Reviewers never see this. It is used only for aggregate reporting.
                  </p>
                </div>

                <div className="grid gap-4 sm:grid-cols-3">
                  <label className="space-y-1 text-xs font-medium text-slate-700">
                    School / College
                    <select
                      value={form.school}
                      onChange={(e) => updateField('school', e.target.value as School)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-bruin-500"
                    >
                      {(Object.keys(SCHOOL_LABELS) as School[]).map((val) => (
                        <option key={val} value={val}>
                          {SCHOOL_LABELS[val]}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="space-y-1 text-xs font-medium text-slate-700">
                    Gender Identity
                    <select
                      value={form.gender}
                      onChange={(e) => updateField('gender', e.target.value as Gender)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-bruin-500"
                    >
                      {(Object.keys(GENDER_LABELS) as Gender[]).map((val) => (
                        <option key={val} value={val}>
                          {GENDER_LABELS[val]}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="space-y-1 text-xs font-medium text-slate-700">
                    First-Generation College Student
                    <select
                      value={form.first_gen}
                      onChange={(e) => updateField('first_gen', e.target.value as FirstGen)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-bruin-500"
                    >
                      {(Object.keys(FIRST_GEN_LABELS) as FirstGen[]).map((val) => (
                        <option key={val} value={val}>
                          {FIRST_GEN_LABELS[val]}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="space-y-1.5">
                  <span className="text-xs font-medium text-slate-700">Race & Ethnicity</span>
                  <div className="grid gap-2 rounded-lg border border-slate-200 bg-white p-3 sm:grid-cols-2">
                    {RACE_OPTIONS.map((opt) => (
                      <label key={opt.value} className="flex items-center gap-2 text-xs text-slate-700">
                        <input
                          type="checkbox"
                          value={opt.value}
                          checked={form.race_ethnicity.includes(opt.value)}
                          onChange={(e) => {
                            const checked = e.target.checked
                            setForm((prev) => {
                              let updated: RaceEthnicity[]
                              if (opt.value === 'undisclosed') {
                                updated = checked ? ['undisclosed'] : []
                              } else if (checked) {
                                updated = [
                                  ...prev.race_ethnicity.filter((r) => r !== 'undisclosed'),
                                  opt.value,
                                ]
                              } else {
                                updated = prev.race_ethnicity.filter((r) => r !== opt.value)
                              }
                              return {
                                ...prev,
                                race_ethnicity: updated.length ? updated : ['undisclosed'],
                              }
                            })
                          }}
                          className="h-4 w-4 rounded border-slate-300 text-bruin-600 focus:ring-bruin-500"
                        />
                        {opt.label}
                      </label>
                    ))}
                  </div>
                </div>

                <label className="block space-y-1 text-sm font-medium text-slate-700 pt-2">
                  <span>
                    Any additional comments or extenuating circumstances?{' '}
                    <span className="font-normal text-slate-400">(optional)</span>
                  </span>
                  <textarea
                    value={form.additional_comments}
                    onChange={(e) => updateField('additional_comments', e.target.value)}
                    rows={3}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
                  />
                </label>
              </div>

              {/* Review Section 5: Review Confirmation Checkbox */}
              <label className="flex items-start gap-3 rounded-xl border border-bruin-200 bg-bruin-50/70 p-4 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={reviewConfirmed}
                  onChange={(e) => setReviewConfirmed(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-bruin-600 focus:ring-bruin-500"
                />
                <div className="text-xs text-slate-800 leading-relaxed">
                  <span className="font-bold text-bruin-950 block text-xs">
                    I confirm that I have reviewed my application
                  </span>
                  All information and responses provided above are accurate and my own work. I am ready to submit my application for this recruitment cycle.
                </div>
              </label>
            </div>
          )}

          {error && <p className="text-sm font-medium text-danger" role="alert">{error}</p>}

          {/* Stepper Navigation Controls */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
            <div>
              {currentStep > 1 && (
                <button
                  key="nav-back-btn"
                  type="button"
                  onClick={() => setCurrentStep((prev) => prev - 1)}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  ← Back
                </button>
              )}
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => navigate('/progress')}
                className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                Cancel
              </button>

              {currentStep < 4 ? (
                <button
                  key={`btn-continue-${currentStep}`}
                  type="button"
                  onClick={() => {
                    if (currentStep === 1 && !step1Valid) {
                      setError(
                        'Please fill out all required academic and personal details, including your primary major.',
                      )
                      return
                    }
                    if (currentStep === 2 && !step2Valid) {
                      setError(
                        'Please make sure all required essay questions are filled within word limits.',
                      )
                      return
                    }
                    if (currentStep === 3 && !step3Valid) {
                      setError('Please upload your resume, blind resume, and headshot.')
                      return
                    }
                    setError(null)
                    setCurrentStep((prev) => prev + 1)
                  }}
                  className="rounded-lg bg-bruin-800 px-5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-bruin-900"
                >
                  Continue →
                </button>
              ) : (
                <button
                  key="btn-final-submit"
                  type="submit"
                  disabled={submitting || !allStepsValid || !reviewConfirmed}
                  className="rounded-lg bg-success px-6 py-2.5 text-xs font-bold text-white shadow-xs hover:bg-success-fg disabled:cursor-not-allowed disabled:opacity-40 transition"
                >
                  {submitting
                    ? 'Submitting Application…'
                    : editing
                      ? 'Save Changes'
                      : 'Submit Application'}
                </button>
              )}
            </div>
          </div>
        </form>
      </Card>
    </div>
  )
}
