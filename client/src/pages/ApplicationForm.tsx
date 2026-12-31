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
import { ApiError, isStale } from '../lib/api'
import { fileHash, uploadApplicationDocument } from '../lib/documents'
import { useAsync } from '../components/useAsync'
import { Button, Card, EmptyState, LoadError, SectionHeading, Skeleton, formatDeadline } from '../components/ui'
import {
  STANDING_LABELS,
  type Application,
  type DocumentKind,
  type DocumentSyncStatus,
  type Standing,
} from '../types'
import { analytics } from '../lib/analytics'
import { ApplicantForm, stepProblem } from '../components/application/ApplicantForm'
import { SameResumeWarning } from '../components/application/FormField'
import {
  applicationDraftKey,
  applicationWindow,
  blankApplication,
  fromApplication,
  sameResumeTwice,
  gpaQuestion,
  readDraft,
  type ApplicationFormState,
} from '../lib/applicationForm'
import { fieldSpec, formSteps } from '../lib/formLayout'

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

export default function ApplicationForm() {
  const { user } = useAuthedSession()
  // The live cycle, not whichever one this browser last looked at: only the
  // live cycle takes applications.
  const { activeCycle: cycle, loading: cycleLoading, error: cycleError, refetch: refetchCycles } = useCycle()
  const navigate = useNavigate()

  const { data: existingApp, loading: appLoading, error: appError, refetch: refetchApp, setData: setApp } = useAsync<Application | null>(
    () => (cycle?.id ? getMyApplication(cycle.id) : Promise.resolve(null)),
    [user.id, cycle?.id],
  )

  const {
    data: dynamicQuestions,
    loading: questionsLoading,
    error: questionsError,
    refetch: refetchQuestions,
    setData: setQuestions,
  } = useAsync<Question[]>(
    () => (cycle?.id ? getQuestions(cycle.id) : Promise.resolve([])),
    [cycle?.id],
  )

  const questions = useMemo(() => dynamicQuestions ?? [], [dynamicQuestions])

  // A step the admin left empty has nothing for an applicant to do.
  const steps = useMemo(() => formSteps(cycle, questions).filter((s) => s.fields.length > 0), [cycle, questions])
  const asks = (field: string) => steps.some((s) => s.fields.includes(field))

  // Counts from 1, and the review step comes after the last of `steps`. A draft may
  // have been saved when the form had more steps.
  const [savedStep, setCurrentStep] = useState(1)
  const currentStep = Math.min(savedStep, steps.length + 1)
  // Start from what sign-up already asked for. The email matters most: it is how
  // the team reaches them, and the account's address is known to be theirs.
  const blankForm = useMemo<ApplicationFormState>(
    () => ({
      ...blankApplication,
      first_name: user.first_name ?? '',
      last_name: user.last_name ?? '',
      email: user.email,
    }),
    [user.first_name, user.last_name, user.email],
  )
  const [form, setForm] = useState<ApplicationFormState>(blankForm)
  const [responses, setResponses] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)
  const [uploading, setUploading] = useState<DocumentKind[]>([])
  const [fileErrors, setFileErrors] = useState<Partial<Record<DocumentKind, string>>>({})
  const [error, setError] = useState<string | null>(null)
  // Continue was refused on this step, so mark the fields still in the way.
  const [refused, setRefused] = useState(false)
  // They asked for a later step and were brought to the one in the way.
  const [sentBack, setSentBack] = useState(false)
  // Each refusal moves focus to the first of those fields, which may be off screen.
  const [focusProblem, setFocusProblem] = useState(0)
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (focusProblem === 0) return
    const field = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')
    // A set of options is marked as a whole; its first option takes the focus.
    const control = field?.matches('[role]') ? field.querySelector<HTMLElement>('input') : field
    control?.focus()
  }, [focusProblem])
  // The page scrolls inside <main>, and the steps differ in height: without
  // this, Continue lands partway down the next step.
  const goToStep = (step: number) => {
    setError(null)
    setRefused(false)
    setSentBack(false)
    setCurrentStep(step)
    document.querySelector('main')?.scrollTo({ top: 0 })
  }
  // It was saved elsewhere since this page loaded, so they choose which to keep.
  const [clash, setClash] = useState<'choose' | 'kept' | null>(null)
  const [seenVersion, setSeenVersion] = useState<string>()
  const [lastSaved, setLastSaved] = useState<Date | null>(null)
  const [restoredDraft, setRestoredDraft] = useState(false)
  const [reviewConfirmed, setReviewConfirmed] = useState(false)

  const draftKey = cycle?.id ? applicationDraftKey(user.id, cycle.id) : null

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
    const draft = draftKey ? readDraft<ApplicationFormState>(localStorage.getItem(draftKey), draftBase) : null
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
    if (submitting || isPastDeadline || !(isDirty || uploading.length > 0)) return

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = 'You have changes you have not submitted. Are you sure you want to leave?'
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [submitting, isPastDeadline, isDirty, uploading.length])

  function discardDraft() {
    const question = editing
      ? 'Discard the changes you made and go back to the application you submitted?'
      : 'Start over? This clears everything you have filled in, including the files you uploaded.'
    if (!window.confirm(question)) return
    if (draftKey) localStorage.removeItem(draftKey)
    setForm(start.form)
    setResponses(start.responses)
    setCurrentStep(1)
    setSentBack(false)
    setRestoredDraft(false)
    setLastSaved(null)
    setReviewConfirmed(false)
    setRefused(false)
    setError(null)
    setFileErrors({})
  }

  const gpaAsked = gpaQuestion(cycle, form.standing, form.grad_year)

  function updateResponse(questionId: string, answer: string) {
    setResponses((prev) => ({ ...prev, [questionId]: answer }))
  }

  async function handleFileUpload(kind: DocumentKind, file: File) {
    setFileErrors((prev) => ({ ...prev, [kind]: undefined }))
    setUploading((prev) => [...prev, kind])
    try {
      // No application yet: the Worker puts the file in the applicant's own folder.
      const [res, hash] = await Promise.all([
        uploadApplicationDocument(existingApp?.id ?? null, kind, file),
        kind === 'headshot' ? '' : fileHash(file),
      ])
      setForm((prev) => ({
        ...prev,
        [`${kind}_filename`]: res.filename,
        [`${kind}_storage_path`]: res.storage_path,
        [`${kind}_preview_url`]: res.preview_url,
        [`${kind}_byte_size`]: res.byte_size,
        ...(kind === 'headshot' ? {} : { [`${kind}_hash`]: hash }),
      }))
    } catch (err) {
      setFileErrors((prev) => ({ ...prev, [kind]: err instanceof Error ? err.message : 'File upload failed.' }))
    } finally {
      setUploading((prev) => prev.filter((k) => k !== kind))
    }
  }

  const values = {
    cycle: { season: cycle?.season ?? 'fall', year: cycle?.year ?? new Date().getFullYear() } as const,
    questions,
    help: cycle?.form_layout?.help,
    form,
    responses,
    editing,
  }
  const problems = steps.map((step) => stepProblem(step, values, existingApp?.grad_year))
  const firstBadStep = problems.findIndex((p) => p !== null)
  const problem = problems[currentStep - 1]
  const onReview = currentStep > steps.length

  const canOpen = (i: number) => i < currentStep || problems.slice(0, i).every((p) => p === null)
  /** Open a step, or the first unfinished one before it, marked, with the reason. */
  const openStep = (i: number) => {
    if (canOpen(i)) return goToStep(i + 1)
    goToStep(firstBadStep + 1)
    setRefused(true)
    setSentBack(true)
  }

  /** Bring the form up to date. True when its questions are not the ones on screen. */
  async function loadChangedForm(cycleId: string): Promise<boolean> {
    try {
      const [latest] = await Promise.all([getQuestions(cycleId), refetchCycles()])
      if (JSON.stringify(latest) === JSON.stringify(questions)) return false
      setQuestions(latest)
      return true
    } catch {
      return false // the refusal itself is still shown
    }
  }

  async function settle(keep: 'latest' | 'mine') {
    if (!cycle) return
    setSubmitting(true)
    setError(null)
    try {
      const latest = await getMyApplication(cycle.id)
      setSeenVersion(latest?.version)
      if (keep === 'latest') {
        if (draftKey) localStorage.removeItem(draftKey)
        setApp(latest) // the form starts again from this
        setReviewConfirmed(false)
      }
      setClash(keep === 'mine' ? 'kept' : null)
    } catch {
      setError('Could not load the latest version. Check your connection and try again.')
    } finally {
      setSubmitting(false)
    }
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    setError(null)

    if (!cycle?.id) {
      setError('No active cycle found. Please contact ATS support.')
      return
    }

    if (uploading.length > 0) return // the button is off, and says so
    if (firstBadStep !== -1) return // the review step already says what is missing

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
        await updateApplication(existingApp.id, { ...payload, seen_version: seenVersion ?? existingApp.version })
      } else {
        await createApplication(payload)
      }

      if (draftKey) {
        localStorage.removeItem(draftKey)
      }

      analytics.submitApplication({ grad_year: form.grad_year })
      navigate('/progress')
    } catch (err) {
      if (isStale(err)) return setClash('choose')
      // Refused, perhaps because the form changed after this page loaded it.
      if (err instanceof ApiError && err.status === 422 && (await loadChangedForm(cycle.id))) {
        setReviewConfirmed(false)
        setError('The application form changed while you were filling it in. Your answers are kept. Please check each step again before you submit.')
        return
      }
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
              : `Complete the ${steps.length + 1} steps below by ${deadline} to apply to The Bruin Group.`
          }
        />
        {lastSaved && (
          <span className="text-xs font-medium text-slate-600 bg-slate-100 px-3 py-1.5 rounded-full">
            {editing
              ? 'Changes not submitted yet'
              : `Draft saved in this browser ${lastSaved.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`}
          </span>
        )}
      </div>

      {restoredDraft && (
        <div className="flex items-center justify-between gap-4 rounded-xl bg-bruin-50 border border-bruin-200 px-4 py-3 text-xs text-bruin-900">
          <span>
            {editing
              ? 'We kept the changes you made earlier. They are not submitted until you save them in the last step.'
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

      <form
        ref={formRef}
        onSubmit={handleSubmit}
        // Clicking away saves now, not in 800ms, so a quick click on the
        // sidebar loses nothing. Not on unmount: signing out clears drafts
        // first, and that would write one back.
        onBlur={() => pendingSave.current?.()}
        aria-busy={submitting}
        noValidate
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
            e.preventDefault()
          }
        }}
      >
        <ApplicantForm
          steps={steps}
          current={currentStep - 1}
          onStep={openStep}
          canOpen={canOpen}
          done={(i) => problems[i] === null}
          values={values}
          problems={refused ? problem?.fields : undefined}
          notice={
            sentBack && problem && (
              <p
                role="alert"
                className="rounded-xl border border-warning/30 bg-warning-bg px-4 py-3 text-sm font-medium text-warning-fg"
              >
                Finish step {currentStep} before moving on. {problem.message}
              </p>
            )
          }
          onChange={(changes) => setForm((prev) => ({ ...prev, ...changes }))}
          onAnswer={updateResponse}
          onFile={handleFileUpload}
          uploading={uploading}
          fileErrors={fileErrors}
          confirm={
            <>
              {asks('name_blocked_resume') && sameResumeTwice(form) && <SameResumeWarning />}
              {/* It may have failed after they left the step it is on. */}
              {(Object.keys(fileErrors) as DocumentKind[]).filter((kind) => fileErrors[kind]).map((kind) => (
                <p key={kind} role="alert" className="text-sm font-medium text-danger">
                  The last {fieldSpec(kind).label.toLowerCase()} you chose was not saved. {fileErrors[kind]}
                </p>
              ))}
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-bruin-200 bg-bruin-50/70 p-4 select-none">
                <input
                  type="checkbox"
                  checked={reviewConfirmed}
                  onChange={(e) => setReviewConfirmed(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-bruin-600 focus:ring-bruin-500"
                />
                <span className="text-xs leading-relaxed text-slate-800">
                  <span className="block font-bold text-bruin-950">I confirm that I have reviewed my application</span>
                  All information and responses provided above are accurate and my own work. I am ready to submit my
                  application for this recruitment cycle.
                </span>
              </label>
            </>
          }
          footer={
            <>
              {/* A restored draft can open on the review with an earlier step
                  unfinished, where the submit button is disabled and would not say why. */}
              {(error || (refused && !sentBack && problem) || (onReview && firstBadStep !== -1)) && (
                <div className="space-y-1 text-sm font-medium text-danger" role="alert">
                  {error && <p>{error}</p>}
                  {refused && !sentBack && problem && <p>{problem.message}</p>}
                  {onReview && firstBadStep !== -1 && (
                    <p>
                      Step {firstBadStep + 1}: {problems[firstBadStep]?.message}
                    </p>
                  )}
                </div>
              )}
              {clash === 'choose' && (
                <div role="alert" className="space-y-2 rounded-xl border border-warning/30 bg-warning-bg px-4 py-3 text-sm font-medium text-warning-fg">
                  <p>
                    Your application was changed after you opened this page, perhaps in another tab. Nothing was saved
                    just now, and what you typed is still here.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" variant="secondary" disabled={submitting} onClick={() => settle('latest')}>
                      Use the latest version
                    </Button>
                    <Button type="button" variant="secondary" disabled={submitting} onClick={() => settle('mine')}>
                      Keep what’s on this page
                    </Button>
                  </div>
                </div>
              )}
              {clash === 'kept' && (
                <p role="status" className="text-sm font-medium text-slate-700">
                  Kept what’s on this page. Save your changes to replace the other version.
                </p>
              )}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                <div>
                  {currentStep > 1 && (
                    <Button type="button" variant="secondary" onClick={() => goToStep(currentStep - 1)}>
                      ← Back
                    </Button>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <Button type="button" variant="secondary" onClick={() => navigate('/progress')}>
                    Cancel
                  </Button>
                  {onReview ? (
                    <button
                      key="submit"
                      type="submit"
                      disabled={submitting || uploading.length > 0 || firstBadStep !== -1 || !reviewConfirmed}
                      className="rounded-lg bg-success px-6 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-success-fg disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {uploading.length > 0 ? 'Uploading files…' : submitting ? 'Submitting Application…' : editing ? 'Save Changes' : 'Submit Application'}
                    </button>
                  ) : (
                    <Button
                      key="continue"
                      type="button"
                      onClick={() => {
                        if (problem) {
                          setRefused(true)
                          setSentBack(false)
                          setFocusProblem((n) => n + 1)
                          return
                        }
                        goToStep(currentStep + 1)
                      }}
                    >
                      Continue →
                    </Button>
                  )}
                </div>
              </div>
            </>
          }
        />
      </form>
    </div>
  )
}
