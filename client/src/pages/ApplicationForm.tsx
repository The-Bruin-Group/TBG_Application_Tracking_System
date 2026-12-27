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
import { IMAGE_ACCEPT } from '../lib/imageUploads'
import { UCLA_MINORS } from '../lib/uclaData'
import { useAsync } from '../components/useAsync'
import { Card, EmptyState, LoadError, SectionHeading, Skeleton, formatDeadline } from '../components/ui'
import { CheckIcon } from '../components/icons'
import {
  HEAR_ABOUT_LABELS,
  STANDING_LABELS,
  type Application,
  type DocumentKind,
  type DocumentSyncStatus,
  type HearAbout,
  type Standing,
} from '../types'
import { analytics } from '../lib/analytics'
import { AnswerField } from '../components/AnswerField'
import {
  answerIsValid,
  answersProblem,
  applicationWindow,
  fieldEnabled,
  filesProblem,
  gpaQuestion,
  gradYearRange,
  majorOptions,
  profileProblem,
  readDraft,
  splitMajors,
  wordLimit,
  type OptionalField,
  type ProfileFields,
} from '../lib/applicationForm'
import { countWords } from '../lib/wordCount'

const HEAR_ABOUT_OPTIONS = (Object.keys(HEAR_ABOUT_LABELS) as HearAbout[]).map((value) => ({
  value,
  label: HEAR_ABOUT_LABELS[value],
}))

const initialFormState = {
  first_name: '',
  middle_name: '',
  last_name: '',
  email: '',
  phone: '',
  // Empty, not a guess: with years at UCLA it decides who counts as a transfer.
  grad_year: 0,
  standing: '' as Standing | '',
  primary_major: '',
  secondary_major: '',
  majors: '',
  minor: '',
  gpa: 0,
  hear_about: [] as HearAbout[],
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
}

type FormState = typeof initialFormState

const STEPS = [
  { id: 1, title: 'Background & Academics', desc: 'Personal & UCLA details' },
  { id: 2, title: 'Written Responses', desc: 'Questions for this cycle' },
  { id: 3, title: 'Document Uploads', desc: 'Files we need' },
  { id: 4, title: 'Review & Submit', desc: 'Check and confirm' },
]

/**
 * What to tell an applicant about a document on their submitted application.
 *
 * An application from an old spreadsheet import can have a row whose file was
 * never copied across. Reporting the filename there would claim more than is
 * true; reporting nothing would look like it went missing.
 */
function documentStatusLabel(
  status: DocumentSyncStatus | undefined,
  filename: string | undefined,
  path: string | undefined,
): string {
  if (status === 'pending' || status === 'failed') return 'Could not be imported — please contact us'
  // A cycle can switch a file off, so having none is normal, not an upload.
  return filename || (path ? 'Uploaded' : 'Not provided')
}

/** A submitted application as the form holds it: what editing starts from. */
function fromApplication(app: Application): { form: FormState; responses: Record<string, string> } {
  const rawMajors = app.majors ?? app.major ?? ''
  const { primary, secondary } = splitMajors(rawMajors)
  const responses: Record<string, string> = {}
  for (const r of app.responses) {
    if (r.prompt_id) responses[r.prompt_id] = r.answer
  }
  return {
    responses,
    form: {
      first_name: app.first_name ?? '',
      middle_name: app.middle_name ?? '',
      last_name: app.last_name ?? '',
      email: app.email ?? '',
      phone: app.phone ?? '',
      grad_year: app.grad_year ?? 0,
      standing: app.standing ?? '',
      primary_major: primary,
      secondary_major: secondary,
      majors: rawMajors,
      minor: app.minor ?? '',
      gpa: app.gpa ?? 0,
      hear_about: app.hear_about ?? [],
      resume_filename: app.resume_filename ?? '',
      resume_storage_path: app.resume_url ?? '',
      resume_preview_url: app.resume_url ?? '',
      resume_byte_size: 0,
      name_blocked_resume_filename: app.name_blocked_resume_filename ?? '',
      name_blocked_resume_storage_path: app.name_blocked_resume_url ?? '',
      name_blocked_resume_preview_url: app.name_blocked_resume_url ?? '',
      name_blocked_resume_byte_size: 0,
      headshot_filename: app.headshot_filename ?? '',
      headshot_storage_path: app.headshot_url ?? '',
      headshot_preview_url: '',
      headshot_byte_size: 0,
    },
  }
}

export default function ApplicationForm() {
  const { user } = useAuthedSession()
  // The live cycle, not whichever one this browser last looked at: only the
  // live cycle takes applications.
  const { activeCycle: cycle, loading: cycleLoading, error: cycleError, refetch: refetchCycles } = useCycle()
  const navigate = useNavigate()

  const { data: existingApp, loading: appLoading, error: appError, refetch: refetchApp } = useAsync<Application | null>(
    () => (cycle?.id ? getMyApplication(cycle.id) : Promise.resolve(null)),
    [user.id, cycle?.id],
  )

  const {
    data: dynamicQuestions,
    loading: questionsLoading,
    error: questionsError,
    refetch: refetchQuestions,
  } = useAsync<Question[]>(
    () => (cycle?.id ? getQuestions(cycle.id) : Promise.resolve([])),
    [cycle?.id],
  )

  const questions = useMemo(() => dynamicQuestions ?? [], [dynamicQuestions])

  const asks = (field: OptionalField) => fieldEnabled(cycle?.field_config, field)

  const [currentStep, setCurrentStep] = useState(1)
  // Start from what sign-up already asked for. The email matters most: it is how
  // the team reaches them, and the account's address is known to be theirs.
  const blankForm = useMemo<FormState>(
    () => ({
      ...initialFormState,
      first_name: user.first_name ?? '',
      last_name: user.last_name ?? '',
      email: user.email,
    }),
    [user.first_name, user.last_name, user.email],
  )
  const [form, setForm] = useState<FormState>(blankForm)
  const [responses, setResponses] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)
  const [uploadingKind, setUploadingKind] = useState<DocumentKind | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Continue was refused on this step, so mark the fields still in the way.
  const [refused, setRefused] = useState(false)
  // The page scrolls inside <main>, and the steps differ in height: without
  // this, Continue lands partway down the next step.
  const goToStep = (step: number) => {
    setError(null)
    setRefused(false)
    setCurrentStep(step)
    document.querySelector('main')?.scrollTo({ top: 0 })
  }
  const [lastSaved, setLastSaved] = useState<Date | null>(null)
  const [restoredDraft, setRestoredDraft] = useState(false)
  const [reviewConfirmed, setReviewConfirmed] = useState(false)

  const draftKey = useMemo(() => {
    return cycle?.id ? `tbg_app_draft_${user.id}_${cycle.id}` : null
  }, [user.id, cycle?.id])

  const status = applicationWindow(cycle)
  const deadline = cycle ? formatDeadline(cycle.applications_close_at) : 'the deadline'
  const isPastDeadline = status !== 'open'
  const editing = Boolean(existingApp)

  // What the form holds with nothing changed: the submitted application, or blank.
  const start = useMemo(
    () => (existingApp ? fromApplication(existingApp) : { form: blankForm, responses: {} as Record<string, string> }),
    [existingApp, blankForm],
  )
  const draftBase = useMemo(() => (existingApp ? JSON.stringify(start) : undefined), [existingApp, start])
  const isDirty =
    JSON.stringify(form) !== JSON.stringify(start.form) ||
    Object.keys({ ...start.responses, ...responses }).some((id) => (responses[id] ?? '') !== (start.responses[id] ?? '')) ||
    (!editing && currentStep > 1)

  // Whether an application exists is not known until it has loaded. Acting on a
  // failed load would save a blank form over someone's unsaved edits.
  const ready = !appLoading && !appError

  // Start from the submission (or blank), then put back any unsaved draft.
  useEffect(() => {
    if (!ready) return
    const draft = draftKey ? readDraft<FormState>(localStorage.getItem(draftKey), draftBase) : null
    setForm({ ...start.form, ...draft?.form })
    setResponses(draft?.responses ?? start.responses)
    if (draft?.currentStep) setCurrentStep(draft.currentStep)
    setRestoredDraft(Boolean(draft))
  }, [ready, start, draftKey, draftBase])

  // Debounced auto-save to localStorage. Edits to a submitted application are
  // kept too: the sidebar and the Back button leave without any warning.
  const pendingSave = useRef<(() => void) | null>(null)
  useEffect(() => {
    if (!ready || submitting || !draftKey || isPastDeadline) return

    const save = () => {
      pendingSave.current = null
      try {
        if (!isDirty) {
          localStorage.removeItem(draftKey)
          setLastSaved(null)
          return
        }
        localStorage.setItem(draftKey, JSON.stringify({ form, responses, currentStep, base: draftBase }))
        setLastSaved(new Date())
      } catch (err) {
        console.warn('Draft auto-save error:', err)
      }
    }
    pendingSave.current = save
    const timer = window.setTimeout(save, 800)

    return () => {
      clearTimeout(timer)
      pendingSave.current = null
    }
  }, [form, responses, currentStep, draftKey, draftBase, isDirty, isPastDeadline, ready, submitting])

  // Closing or reloading the tab with something not submitted
  useEffect(() => {
    if (submitting || isPastDeadline || !isDirty) return

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = 'You have changes you have not submitted. Are you sure you want to leave?'
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [submitting, isPastDeadline, isDirty])

  function discardDraft() {
    if (draftKey) localStorage.removeItem(draftKey)
    setForm(start.form)
    setResponses(start.responses)
    setCurrentStep(1)
    setRestoredDraft(false)
    setLastSaved(null)
    setReviewConfirmed(false)
    setRefused(false)
    setError(null)
  }

  const gpaAsked = gpaQuestion(cycle, form.standing, form.grad_year)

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
  const gradYears = gradYearRange(cycle?.year ?? new Date().getFullYear())
  const profile = profileProblem(
    { ...form, majors: form.majors.trim() || form.primary_major },
    cycle?.field_config,
    cycle?.year ?? new Date().getFullYear(),
    existingApp?.grad_year,
  )
  const step1Problem = profile?.message ?? null
  const step1Valid = step1Problem === null
  const markInvalid = (bad: boolean | undefined) =>
    refused && bad ? { 'aria-invalid': true, 'aria-describedby': 'form-problem' } : undefined
  const mark = (field: keyof ProfileFields) => markInvalid(profile?.fields.includes(field))

  const step2Problem = answersProblem(questions, responses)
  const step2Valid = step2Problem === null
  const step3Problem = filesProblem(form, cycle?.field_config)
  const step3Valid = step3Problem === null

  const allStepsValid = step1Valid && step2Valid && step3Valid

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    setError(null)

    if (!cycle?.id) {
      setError('No active cycle found. Please contact ATS support.')
      return
    }

    if (!allStepsValid) {
      setError(step1Problem ?? step2Problem ?? step3Problem)
      return
    }

    setSubmitting(true)
    try {
      const submissionResponses = questions.map((q) => ({
        prompt_id: q.id,
        prompt: q.prompt,
        answer: responses[q.id] ?? '',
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
        gpa: asks('gpa') ? Number(form.gpa.toFixed(2)) : (existingApp?.gpa ?? null),
        gpa_type: gpaAsked.type,
        hear_about: form.hear_about,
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

  // Without the questions the form would look complete with every essay missing,
  // and without knowing about an existing application it would offer a second.
  // A failed cycle load looks the same as no cycle being open. A failed refresh
  // doesn't: the cycle from before is still there, so leave the form alone.
  if ((cycleError && !cycle) || appError || questionsError) {
    return (
      <Card>
        <LoadError
          title="We couldn't load your application. Nothing you saved has been lost."
          onRetry={() => {
            if (cycleError) void refetchCycles()
            if (appError) refetchApp()
            if (questionsError) refetchQuestions()
          }}
        />
      </Card>
    )
  }

  if (!existingApp && (status === 'none' || status === 'upcoming')) {
    return (
      <Card>
        <EmptyState
          title="Applications aren't open yet"
          hint={
            status === 'upcoming' && cycle
              ? `Applications for ${cycle.name} open ${formatDeadline(cycle.applications_open_at)}.`
              : 'Check back when the next recruitment cycle begins.'
          }
        />
      </Card>
    )
  }

  if (!existingApp && isPastDeadline) {
    return (
      <Card>
        <EmptyState
          title="Applications are closed"
          hint={
            cycle
              ? `The deadline to apply was ${formatDeadline(cycle.applications_close_at)}.`
              : 'The deadline to apply has passed.'
          }
        />
      </Card>
    )
  }

  // The status page hides the way here, but the sidebar and the address bar don't.
  if (existingApp?.status === 'withdrawn') {
    return (
      <Card>
        <EmptyState
          title="This application has been withdrawn"
          hint="It can no longer be edited. If this was a mistake, please contact us."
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
          subtitle={
            status === 'upcoming' && cycle
              ? `Applications open ${formatDeadline(cycle.applications_open_at)}. You can edit yours then.`
              : 'The deadline has passed — your submission is now read-only.'
          }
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
                {documentStatusLabel(existingApp.resume_sync_status, existingApp.resume_filename, existingApp.resume_url)}
              </p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Name-blocked resume</p>
              <p className="mt-1 text-sm text-slate-700">
                {documentStatusLabel(
                  existingApp.name_blocked_resume_sync_status,
                  existingApp.name_blocked_resume_filename,
                  existingApp.name_blocked_resume_url,
                )}
              </p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Headshot</p>
              <p className="mt-1 text-sm text-slate-700">{documentStatusLabel(undefined, existingApp.headshot_filename, existingApp.headshot_url)}</p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Phone</p>
              <p className="mt-1 text-sm text-slate-700">{existingApp.phone || 'Not provided'}</p>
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
              ? `Update any field and save your changes by ${deadline}.`
              : `Complete the 4 steps below by ${deadline} to apply to The Bruin Group.`
          }
        />
        {lastSaved && (
          <span className="text-xs font-medium text-slate-600 bg-slate-100 px-3 py-1.5 rounded-full">
            {editing
              ? 'Changes not submitted yet'
              : `Draft saved ${lastSaved.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`}
          </span>
        )}
      </div>

      {restoredDraft && (
        <div className="flex items-center justify-between gap-4 rounded-xl bg-bruin-50 border border-bruin-200 px-4 py-3 text-xs text-bruin-900">
          <span>
            {editing
              ? 'We kept the changes you made earlier. They are not submitted until you save them in step 4.'
              : 'We restored your previous draft so you can pick up where you left off.'}
          </span>
          <button
            type="button"
            onClick={discardDraft}
            className="font-semibold text-bruin-700 hover:underline"
          >
            {editing ? 'Discard changes' : 'Start Fresh'}
          </button>
        </div>
      )}

      {/* Stepper Navigation */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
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
                  goToStep(step.id)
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
                <p className={`text-xs font-semibold ${isCurrent ? 'text-bruin-900' : 'text-slate-700'}`}>
                  {step.title}
                </p>
                <p className="hidden text-[11px] text-slate-500 xl:block">{step.desc}</p>
              </div>
            </button>
          )
        })}
      </div>

      <Card className="px-6 py-6">
        <form
          onSubmit={handleSubmit}
          // Clicking away saves now, not in 800ms, so a quick click on the
          // sidebar loses nothing. Not on unmount: signing out clears drafts
          // first, and that would write one back.
          onBlur={() => pendingSave.current?.()}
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

              <div className="grid items-end gap-4 sm:grid-cols-3">
                <label className="space-y-1 text-sm font-medium text-slate-700">
                  First name *
                  <input
                    required
                    {...mark('first_name')}
                    value={form.first_name}
                    onChange={(e) => updateField('first_name', e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
                  />
                </label>
                {asks('middle_name') && (
                <label className="space-y-1 text-sm font-medium text-slate-700">
                  Middle name <span className="font-normal text-slate-500">(optional)</span>
                  <input
                    {...mark('middle_name')}
                    value={form.middle_name}
                    onChange={(e) => updateField('middle_name', e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
                  />
                </label>
                )}
                <label className="space-y-1 text-sm font-medium text-slate-700">
                  Last name *
                  <input
                    required
                    {...mark('last_name')}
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
                    {...mark('email')}
                    value={form.email}
                    onChange={(e) => updateField('email', e.target.value)}
                    placeholder="you@ucla.edu"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
                  />
                </label>
                {asks('phone') && (
                <label className="space-y-1 text-sm font-medium text-slate-700">
                  Phone number *
                  <input
                    required
                    {...mark('phone')}
                    value={form.phone}
                    onChange={(e) => updateField('phone', e.target.value)}
                    placeholder="(310) 555-0100"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
                  />
                </label>
                )}
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <label className="space-y-1 text-sm font-medium text-slate-700">
                  How Many Years Have You Attended UCLA? *
                  <select
                    required
                    {...mark('standing')}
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
                  <p className="text-xs font-normal text-slate-500">
                    {editing
                      ? 'Locked after submission — contact an admin if this needs to change.'
                      : 'Transfers: count only your years at UCLA, so choose 0 – 1 if this is your first. You can’t change this after you submit.'}
                  </p>
                </label>

                <label className="space-y-1 text-sm font-medium text-slate-700">
                  Expected Graduation Year *
                  <input
                    required
                    type="number"
                    min={gradYears.min}
                    max={gradYears.max}
                    placeholder="YYYY"
                    {...mark('grad_year')}
                    value={form.grad_year || ''}
                    onChange={(e) => updateField('grad_year', Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
                  />
                </label>
              </div>

              {/* Major(s) & Minor(s) UCLA Standard Dropdowns */}
              <div className="grid items-end gap-4 sm:grid-cols-3">
                <label className="space-y-1 text-sm font-medium text-slate-700">
                  Primary Major / Pre-major *
                  <select
                    required
                    {...mark('majors')}
                    value={form.primary_major}
                    onChange={(e) => updatePrimaryMajor(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
                  >
                    <option value="" disabled>
                      Select UCLA Major…
                    </option>
                    {majorOptions(form.primary_major).map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1 text-sm font-medium text-slate-700">
                  Double Major <span className="font-normal text-slate-500">(optional)</span>
                  <select
                    value={form.secondary_major}
                    onChange={(e) => updateSecondaryMajor(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
                  >
                    <option value="None">None (Single Major)</option>
                    {majorOptions(form.secondary_major).map((m) => (
                      <option key={`double-${m}`} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </label>

                {asks('minor') && (
                <label className="space-y-1 text-sm font-medium text-slate-700">
                  Minor <span className="font-normal text-slate-500">(optional)</span>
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
                )}
              </div>

              {asks('gpa') && (
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="space-y-1 text-sm font-medium text-slate-700">
                  {gpaAsked.label} *
                  <input
                    required
                    type="number"
                    step="0.01"
                    min="0"
                    max="4.0"
                    {...mark('gpa')}
                    value={form.gpa || ''}
                    onChange={(e) => updateField('gpa', Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
                  />
                  <p className="text-xs font-normal text-slate-500">
                    {gpaAsked.hint}
                  </p>
                </label>
              </div>
              )}

              {asks('hear_about') && (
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
              )}
            </div>
          )}

          {/* STEP 2: Written Responses */}
          {currentStep === 2 && (
            <div className="space-y-6">
              <div className="border-b border-slate-100 pb-3">
                <h3 className="text-base font-semibold text-slate-900">Step 2: Written responses</h3>
                <p className="text-xs text-slate-500">Answer each question. Written answers have a word limit.</p>
              </div>

              {questions.length === 0 && (
                <p className="text-sm text-slate-500">There are no written questions this cycle.</p>
              )}
              {questions.map((q) => (
                <AnswerField
                  key={q.id}
                  question={q}
                  answer={responses[q.id] ?? ''}
                  onChange={(answer) => updateResponse(q.id, answer)}
                  problemId={refused && !answerIsValid(q, responses[q.id] ?? '') ? 'form-problem' : undefined}
                />
              ))}
            </div>
          )}

          {/* STEP 3: Document Uploads */}
          {currentStep === 3 && (
            <div className="space-y-6">
              <div className="border-b border-slate-100 pb-3">
                <h3 className="text-base font-semibold text-slate-900">Step 3: Document Uploads</h3>
                <p className="text-xs text-slate-500">
                  Upload each file below. PDFs up to 10MB, photos up to 5MB.
                </p>
              </div>

              <div className="grid gap-6 sm:grid-cols-3">
                {/* 1. Standard Resume */}
                {asks('resume') && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 flex flex-col justify-between">
                  <div className="space-y-1">
                    <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">Resume (PDF) *</span>
                    <p className="text-[11px] text-slate-500">Standard 1-page PDF resume with full details.</p>
                  </div>
                  <div className="mt-4 space-y-2">
                    {form.resume_filename ? (
                      <div className="rounded-lg bg-white border border-slate-200 p-2.5 text-xs flex items-center justify-between">
                        <span className="font-medium text-slate-800 truncate max-w-[140px]">{form.resume_filename}</span>
                        <span className="text-[10px] text-success font-bold uppercase">Ready</span>
                      </div>
                    ) : null}
                    <label className="flex cursor-pointer items-center justify-center rounded-lg bg-bruin-800 px-3 py-2 text-xs font-semibold text-white shadow-xs hover:bg-bruin-900 transition has-focus-visible:ring-2 has-focus-visible:ring-bruin-400 has-focus-visible:ring-offset-2">
                      {uploadingKind === 'resume' ? 'Uploading…' : form.resume_filename ? 'Replace Resume' : 'Choose PDF'}
                      <input
                        type="file"
                        accept="application/pdf"
                        disabled={uploadingKind === 'resume'}
                        {...markInvalid(!form.resume_filename)}
                        className="sr-only"
                        onChange={(e) => {
                          const file = e.target.files?.[0]
                          e.target.value = '' // so choosing the same file again retries
                          if (file) handleFileUpload('resume', file)
                        }}
                      />
                    </label>
                  </div>
                </div>
                )}

                {/* 2. Name-Blocked Resume */}
                {asks('name_blocked_resume') && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 flex flex-col justify-between">
                  <div className="space-y-1">
                    <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                      Name-Blocked Resume *
                    </span>
                    <p className="text-[11px] text-slate-500">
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
                    <label className="flex cursor-pointer items-center justify-center rounded-lg bg-bruin-800 px-3 py-2 text-xs font-semibold text-white shadow-xs hover:bg-bruin-900 transition has-focus-visible:ring-2 has-focus-visible:ring-bruin-400 has-focus-visible:ring-offset-2">
                      {uploadingKind === 'name_blocked_resume'
                        ? 'Uploading…'
                        : form.name_blocked_resume_filename
                          ? 'Replace File'
                          : 'Choose Blind PDF'}
                      <input
                        type="file"
                        accept="application/pdf"
                        disabled={uploadingKind === 'name_blocked_resume'}
                        {...markInvalid(!form.name_blocked_resume_filename)}
                        className="sr-only"
                        onChange={(e) => {
                          const file = e.target.files?.[0]
                          e.target.value = '' // so choosing the same file again retries
                          if (file) handleFileUpload('name_blocked_resume', file)
                        }}
                      />
                    </label>
                  </div>
                </div>
                )}

                {/* 3. Professional Headshot */}
                {asks('headshot') && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 flex flex-col justify-between">
                  <div className="space-y-1">
                    <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">Headshot Photo *</span>
                    <p className="text-[11px] text-slate-500">
                      Professional portrait photo (JPG, PNG, WEBP). iPhone .HEIC photos are not supported.
                    </p>
                  </div>
                  <div className="mt-4 space-y-2">
                    {form.headshot_filename ? (
                      <div className="rounded-lg bg-white border border-slate-200 p-2.5 text-xs flex items-center justify-between">
                        <span className="font-medium text-slate-800 truncate max-w-[140px]">{form.headshot_filename}</span>
                        <span className="text-[10px] text-success font-bold uppercase">Ready</span>
                      </div>
                    ) : null}
                    <label className="flex cursor-pointer items-center justify-center rounded-lg bg-bruin-800 px-3 py-2 text-xs font-semibold text-white shadow-xs hover:bg-bruin-900 transition has-focus-visible:ring-2 has-focus-visible:ring-bruin-400 has-focus-visible:ring-offset-2">
                      {uploadingKind === 'headshot' ? 'Uploading…' : form.headshot_filename ? 'Replace Photo' : 'Choose Photo'}
                      <input
                        type="file"
                        accept={IMAGE_ACCEPT}
                        disabled={uploadingKind === 'headshot'}
                        {...markInvalid(!form.headshot_filename)}
                        className="sr-only"
                        onChange={(e) => {
                          const file = e.target.files?.[0]
                          e.target.value = '' // so choosing the same file again retries
                          if (file) handleFileUpload('headshot', file)
                        }}
                      />
                    </label>
                  </div>
                </div>
                )}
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
                    onClick={() => goToStep(1)}
                    className="text-xs font-semibold text-bruin-700 hover:text-bruin-900 hover:underline"
                  >
                    Edit Step 1 ↗
                  </button>
                </div>
                <div className="grid gap-3 text-xs sm:grid-cols-3 [&>div]:min-w-0 [&>div]:break-words">
                  <div>
                    <span className="text-slate-500 block text-[11px]">Full Name</span>
                    <span className="font-semibold text-slate-800">
                      {form.first_name} {form.middle_name ? `${form.middle_name} ` : ''}
                      {form.last_name}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block text-[11px]">Email Address</span>
                    <span className="font-semibold text-slate-800">{form.email}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block text-[11px]">Phone Number</span>
                    <span className="font-semibold text-slate-800">{form.phone || '—'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block text-[11px]">Years at UCLA</span>
                    <span className="font-semibold text-slate-800">
                      {form.standing ? STANDING_LABELS[form.standing] : '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block text-[11px]">Graduation Year</span>
                    <span className="font-semibold text-slate-800">{form.grad_year}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block text-[11px]">
                      {gpaAsked.label}
                    </span>
                    <span className="font-semibold text-slate-800">{asks('gpa') ? form.gpa.toFixed(2) : 'Not asked'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block text-[11px]">Primary Major</span>
                    <span className="font-semibold text-slate-800">
                      {form.primary_major || form.majors || '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block text-[11px]">Double Major</span>
                    <span className="font-semibold text-slate-800">
                      {form.secondary_major && form.secondary_major !== 'None'
                        ? form.secondary_major
                        : 'None'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block text-[11px]">Minor</span>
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
                    onClick={() => goToStep(2)}
                    className="text-xs font-semibold text-bruin-700 hover:text-bruin-900 hover:underline"
                  >
                    Edit Step 2 ↗
                  </button>
                </div>
                <div className="space-y-4">
                  {questions.map((q, idx) => {
                    const answer = responses[q.id] ?? ''
                    const words = countWords(answer)
                    return (
                      <div key={q.id || idx} className="space-y-1.5 rounded-lg border border-slate-100 bg-slate-50/60 p-3.5">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-900">{q.prompt}</span>
                          <span className="text-[11px] font-mono text-slate-500 shrink-0">
                            {q.type === 'text' ? `${words} / ${wordLimit(q)} words` : ''}
                          </span>
                        </div>
                        <p className="text-xs leading-relaxed text-slate-700 whitespace-pre-wrap">
                          {answer || <span className="italic text-slate-500">No response provided</span>}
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
                    onClick={() => goToStep(3)}
                    className="text-xs font-semibold text-bruin-700 hover:text-bruin-900 hover:underline"
                  >
                    Edit Step 3 ↗
                  </button>
                </div>
                <div className="grid gap-3 text-xs sm:grid-cols-3 [&>div]:min-w-0 [&>div]:break-words">
                  {asks('resume') && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 flex flex-col justify-between">
                    <div>
                      <span className="text-slate-500 block text-[10px] uppercase font-bold tracking-wider">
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
                  )}

                  {asks('name_blocked_resume') && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 flex flex-col justify-between">
                    <div>
                      <span className="text-slate-500 block text-[10px] uppercase font-bold tracking-wider">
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
                  )}

                  {asks('headshot') && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 flex flex-col justify-between">
                    <div>
                      <span className="text-slate-500 block text-[10px] uppercase font-bold tracking-wider">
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
                  )}
                </div>
              </div>

              {/* Review Section 4: Review Confirmation Checkbox */}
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

          {/* A restored draft can open on step 4 with an earlier step unfinished,
              where the submit button is disabled and would not say why. */}
          {(error || (currentStep === 4 && !allStepsValid)) && (
            <p id="form-problem" className="text-sm font-medium text-danger" role="alert">
              {error || step1Problem || step2Problem || step3Problem}
            </p>
          )}

          {/* Stepper Navigation Controls */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
            <div>
              {currentStep > 1 && (
                <button
                  key="nav-back-btn"
                  type="button"
                  onClick={() => goToStep(currentStep - 1)}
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
                    const problem = [step1Problem, step2Problem, step3Problem][currentStep - 1]
                    if (problem) {
                      setError(problem)
                      setRefused(true)
                      return
                    }
                    goToStep(currentStep + 1)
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
