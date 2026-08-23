import { useEffect, useMemo, useState } from 'react'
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
import { useAsync } from '../components/useAsync'
import { Card, EmptyState, SectionHeading, Spinner } from '../components/ui'
import {
  FIRST_GEN_LABELS,
  GENDER_LABELS,
  HEAR_ABOUT_LABELS,
  RACE_LABELS,
  SCHOOL_LABELS,
  STANDING_LABELS,
  type Application,
  type FirstGen,
  type Gender,
  type HearAbout,
  type RaceEthnicity,
  type School,
  type Standing,
} from '../types'
import { analytics } from '../lib/analytics'

// Derived from the canonical label map in types, so the option values, labels,
// and order have a single source of truth shared with anything that displays them.
const HEAR_ABOUT_OPTIONS = (Object.keys(HEAR_ABOUT_LABELS) as HearAbout[]).map((value) => ({
  value,
  label: HEAR_ABOUT_LABELS[value],
}))

const RACE_OPTIONS = (Object.keys(RACE_LABELS) as RaceEthnicity[]).map((value) => ({
  value,
  label: RACE_LABELS[value],
}))

const initialFormState = {
  first_name: '',
  middle_name: '',
  last_name: '',
  email: '',
  phone: '',
  grad_year: new Date().getFullYear(),
  standing: '' as Standing | '',
  majors: '',
  minor: '',
  gpa: 0,
  hear_about: [] as HearAbout[],
  additional_comments: '',
  resume_filename: '',
  resume_preview_url: '',
  name_blocked_resume_filename: '',
  name_blocked_resume_preview_url: '',
  headshot_filename: '',
  gender: 'undisclosed' as Gender,
  race_ethnicity: ['undisclosed'] as RaceEthnicity[],
  first_gen: 'undisclosed' as FirstGen,
  school: 'letters_science' as School,
}

type FormState = typeof initialFormState

/**
 * Counts words the way an applicant would: a token needs at least one letter or
 * digit, so a stray em-dash or bullet doesn't inflate the total. Strips
 * zero-width characters that paste in from Google Docs / Word (which the naive
 * `\s+` split misses, silently merging two words into one).
 */
function countWords(text: string): number {
  const cleaned = text.normalize('NFC').replace(/[\u200B-\u200D\uFEFF]/g, '')
  return (cleaned.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) ?? []).length
}

export default function ApplicationForm() {
  const { user } = useAuthedSession()
  const { cycle, loading: cycleLoading } = useCycle()
  const navigate = useNavigate()

  const { data: existingApp, loading: appLoading } = useAsync<Application | null>(
    () => getMyApplication(user.id, cycle?.id),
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
        word_limit: 250,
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
        word_limit: 250,
      },
    ]
  }, [dynamicQuestions, cycle?.id])

  const [form, setForm] = useState<FormState>(initialFormState)
  const [responses, setResponses] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Editing is allowed only up to the cycle deadline; after it the submission
  // is locked to read-only. Until the cycle loads we assume it is still open.
  const isPastDeadline = cycle ? new Date() >= new Date(cycle.applications_close_at) : false
  const editing = Boolean(existingApp)

  // Pre-fill the form from an existing submission so it can be edited in place.
  // Files carry over via their stored URLs, so nothing needs re-uploading.
  useEffect(() => {
    if (!existingApp) return
    setForm((prev) => ({
      ...prev,
      first_name: existingApp.first_name ?? '',
      middle_name: existingApp.middle_name ?? '',
      last_name: existingApp.last_name ?? '',
      email: existingApp.email ?? '',
      phone: existingApp.phone ?? '',
      grad_year: existingApp.grad_year ?? new Date().getFullYear(),
      standing: existingApp.standing ?? '',
      majors: existingApp.majors ?? existingApp.major ?? '',
      minor: existingApp.minor ?? '',
      gpa: existingApp.gpa ?? 0,
      hear_about: existingApp.hear_about ?? [],
      additional_comments: existingApp.additional_comments ?? '',
      resume_filename: existingApp.resume_filename ?? '',
      resume_preview_url: existingApp.resume_url ?? '',
      name_blocked_resume_filename: existingApp.name_blocked_resume_filename ?? '',
      name_blocked_resume_preview_url: existingApp.name_blocked_resume_url ?? '',
      headshot_filename: existingApp.headshot_filename ?? '',
      gender: existingApp.demographics?.gender ?? 'undisclosed',
      race_ethnicity: existingApp.demographics?.race_ethnicity ?? ['undisclosed'],
      first_gen: existingApp.demographics?.first_gen ?? 'undisclosed',
      school: existingApp.demographics?.school ?? 'letters_science',
    }))

    const respMap: Record<string, string> = {}
    for (const r of existingApp.responses) {
      if (r.prompt_id) respMap[r.prompt_id] = r.answer
    }
    setResponses(respMap)
  }, [existingApp])

  // A freshman applying in a fall cycle has no college coursework yet, so they
  // report a high-school GPA. Everyone else (and any spring cycle) is college.
  const isHsGpa = cycle?.season === 'fall' && form.standing === 'freshman'

  function readFileAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => {
        if (typeof reader.result === 'string') resolve(reader.result)
        else reject(new Error('Failed to read file'))
      }
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(file)
    })
  }

  const hearAboutBody = useMemo(
    () =>
      HEAR_ABOUT_OPTIONS.map((option) => (
        <label key={option.value} className="flex items-center gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            value={option.value}
            checked={form.hear_about.includes(option.value)}
            onChange={(event) => {
              const checked = event.target.checked
              setForm((prev) => ({
                ...prev,
                hear_about: checked
                  ? [...prev.hear_about, option.value]
                  : prev.hear_about.filter((item) => item !== option.value),
              }))
            }}
            className="h-4 w-4 rounded border-slate-300 text-bruin-600 focus:ring-bruin-500"
          />
          {option.label}
        </label>
      )),
    [form.hear_about],
  )

  const raceEthnicityBody = useMemo(
    () =>
      RACE_OPTIONS.map((option) => (
        <label key={option.value} className="flex items-center gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            value={option.value}
            checked={form.race_ethnicity.includes(option.value)}
            onChange={(event) => {
              const checked = event.target.checked
              setForm((prev) => {
                let updated: RaceEthnicity[]
                if (option.value === 'undisclosed') {
                  updated = checked ? ['undisclosed'] : []
                } else if (checked) {
                  updated = [...prev.race_ethnicity.filter((r) => r !== 'undisclosed'), option.value]
                } else {
                  updated = prev.race_ethnicity.filter((r) => r !== option.value)
                }
                return {
                  ...prev,
                  race_ethnicity: updated.length ? updated : ['undisclosed'],
                }
              })
            }}
            className="h-4 w-4 rounded border-slate-300 text-bruin-600 focus:ring-bruin-500"
          />
          {option.label}
        </label>
      )),
    [form.race_ethnicity],
  )

  const essaysValid = useMemo(() => {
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

  const hasRequiredFields =
    Boolean(form.first_name.trim()) &&
    Boolean(form.last_name.trim()) &&
    Boolean(form.email.trim()) &&
    Boolean(form.phone.trim()) &&
    Boolean(form.grad_year) &&
    Boolean(form.standing) &&
    Boolean(form.majors.trim()) &&
    form.gpa > 0 &&
    essaysValid &&
    Boolean(form.resume_filename.trim()) &&
    Boolean(form.resume_preview_url.trim()) &&
    Boolean(form.name_blocked_resume_filename.trim()) &&
    Boolean(form.name_blocked_resume_preview_url.trim()) &&
    Boolean(form.headshot_filename.trim())

  function updateField<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  function updateResponse(questionId: string, answer: string) {
    setResponses((prev) => ({ ...prev, [questionId]: answer }))
  }

  async function handleSubmit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)

    if (!cycle?.id) {
      setError('No active cycle found. Please contact ATS support.')
      return
    }

    if (!hasRequiredFields) {
      setError('Please complete every required field and respect word limits before submitting.')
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
        majors: form.majors,
        minor: form.minor || undefined,
        gpa: Number(form.gpa.toFixed(2)),
        gpa_type: isHsGpa ? 'high_school' : 'college',
        hear_about: form.hear_about,
        additional_comments: form.additional_comments || undefined,
        responses: submissionResponses,
        resume_filename: form.resume_filename,
        resume_url: form.resume_preview_url,
        name_blocked_resume_filename: form.name_blocked_resume_filename,
        name_blocked_resume_url: form.name_blocked_resume_preview_url,
        headshot_filename: form.headshot_filename,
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
      <Card>
        <Spinner label="Loading application record" />
      </Card>
    )
  }

  // Deadline has passed with nothing on file — there is no form to show.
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

  // Submitted and past the deadline — locked to read-only.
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
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Standing</p>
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
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                How did you hear about us
              </p>
              <p className="mt-1 text-sm text-slate-700">
                {existingApp.hear_about?.length
                  ? existingApp.hear_about.map((value) => HEAR_ABOUT_LABELS[value]).join(', ')
                  : '—'}
              </p>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Resume</p>
              <p className="mt-1 text-sm text-slate-700">{existingApp.resume_filename ?? 'Uploaded'}</p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Name-blocked resume</p>
              <p className="mt-1 text-sm text-slate-700">{existingApp.name_blocked_resume_filename ?? 'Uploaded'}</p>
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
      <SectionHeading
        title={editing ? 'Edit your application' : 'Submit your application'}
        subtitle={
          editing
            ? 'Update any field and save your changes.'
            : 'All fields below are saved to your profile.'
        }
      />

      <p className="max-w-3xl text-sm text-slate-600">
        {editing
          ? 'You can keep editing your application until the deadline. After that it becomes read-only.'
          : 'Welcome to the Bruin Group application. Complete the fields below and attach the requested files — you will be able to edit your application until the deadline. After that it becomes read-only.'}
        {cycle && (
          <>
            {' '}
            Deadline: {new Date(cycle.applications_close_at).toLocaleDateString()}.
          </>
        )}
      </p>

      <Card className="px-6 py-6">
        <form className="space-y-6" onSubmit={handleSubmit}>
          <div className="grid gap-4 sm:grid-cols-3">
            <label className="space-y-1 text-sm font-medium text-slate-700">
              First name
              <input
                value={form.first_name}
                onChange={(event) => updateField('first_name', event.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
              />
            </label>
            <label className="space-y-1 text-sm font-medium text-slate-700">
              Middle name <span className="font-normal text-slate-400">(optional)</span>
              <input
                value={form.middle_name}
                onChange={(event) => updateField('middle_name', event.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
              />
            </label>
            <label className="space-y-1 text-sm font-medium text-slate-700">
              Last name
              <input
                value={form.last_name}
                onChange={(event) => updateField('last_name', event.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
              />
            </label>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="space-y-1 text-sm font-medium text-slate-700">
              Email
              <input
                type="email"
                value={form.email}
                onChange={(event) => updateField('email', event.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
              />
            </label>
            <label className="space-y-1 text-sm font-medium text-slate-700">
              Phone number
              <input
                value={form.phone}
                onChange={(event) => updateField('phone', event.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
              />
            </label>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="space-y-1 text-sm font-medium text-slate-700">
              Standing
              <select
                value={form.standing}
                onChange={(event) => updateField('standing', event.target.value as Standing)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
              >
                <option value="" disabled>
                  Select…
                </option>
                {(Object.keys(STANDING_LABELS) as Standing[]).map((value) => (
                  <option key={value} value={value}>
                    {STANDING_LABELS[value]}
                  </option>
                ))}
              </select>
              <p className="text-xs font-normal text-slate-500">
                Based on how many years you’ve been at UCLA.
              </p>
            </label>
            <label className="space-y-1 text-sm font-medium text-slate-700">
              Expected graduation year
              <input
                type="number"
                min={2024}
                value={form.grad_year}
                onChange={(event) => updateField('grad_year', Number(event.target.value))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
              />
            </label>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <label className="space-y-1 text-sm font-medium text-slate-700">
              Major(s) / Pre-major(s)
              <input
                value={form.majors}
                onChange={(event) => updateField('majors', event.target.value)}
                placeholder="e.g. Business Economics, Computer Science"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
              />
            </label>
            <label className="space-y-1 text-sm font-medium text-slate-700">
              Minor(s)
              <input
                value={form.minor}
                onChange={(event) => updateField('minor', event.target.value)}
                placeholder="e.g. Statistics (optional)"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
              />
            </label>
            <label className="space-y-1 text-sm font-medium text-slate-700">
              {isHsGpa ? 'High school GPA' : 'Overall college GPA'}
              <input
                type="number"
                step="0.01"
                min="0"
                max="4.3"
                value={form.gpa}
                onChange={(event) => updateField('gpa', Number(event.target.value))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
              />
              <p className="text-xs font-normal text-slate-500">
                {isHsGpa
                  ? 'For Freshman Applying in Fall, Please Report Your High School GPA'
                  : 'Your cumulative UCLA GPA.'}
              </p>
            </label>
          </div>

          <div className="space-y-1 text-sm font-medium text-slate-700 mb-7">
            How did you hear about The Bruin Group?
            <div className="grid gap-2 rounded-lg border border-slate-200 bg-slate-50 p-4 sm:grid-cols-3">
              {hearAboutBody}
            </div>
          </div>

          {/* Dynamic Questions Rendering */}
          {effectiveQuestions.map((q) => {
            const answer = responses[q.id] ?? responses[q.key] ?? ''
            const words = countWords(answer)
            const maxWords = q.word_limit || 250
            const isOver = words > maxWords

            return (
              <label key={q.id} className="block space-y-1 text-sm font-medium text-slate-700">
                <span>
                  {q.prompt} ({maxWords} words max)
                  {!q.is_required && (
                    <span className="ml-1 text-xs font-normal text-slate-400">(optional)</span>
                  )}
                </span>
                {q.help_text && <p className="text-xs text-slate-500">{q.help_text}</p>}
                <textarea
                  value={answer}
                  onChange={(event) => updateResponse(q.id, event.target.value)}
                  rows={6}
                  maxLength={5000}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
                />
                <p
                  aria-live="polite"
                  className={`text-xs ${!isOver ? 'text-slate-500' : 'text-rose-600'}`}
                >
                  {words} / {maxWords} words{isOver ? ' · over the limit' : ''}
                </p>
              </label>
            )
          })}

          <div className="grid gap-6 sm:grid-cols-3 pt-4">
            <label className="space-y-1 text-sm font-medium text-slate-700">
              Upload a resume (PDF only)
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex cursor-pointer items-center rounded-lg bg-slate-100 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-200">
                  Choose file
                  <input
                    type="file"
                    accept="application/pdf"
                    className="sr-only"
                    onChange={(event) => {
                      const file = event.target.files?.[0]
                      if (!file) return
                      readFileAsDataUrl(file).then((url) => {
                        setForm((prev) => ({
                          ...prev,
                          resume_filename: file.name,
                          resume_preview_url: url,
                        }))
                      })
                    }}
                  />
                </label>
                {form.resume_filename && (
                  <p className="text-sm text-slate-500">{form.resume_filename}</p>
                )}
              </div>
            </label>

            <label className="space-y-1 text-sm font-medium text-slate-700">
              Upload a name-blocked resume (PDF only)
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex cursor-pointer items-center rounded-lg bg-slate-100 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-200">
                  Choose file
                  <input
                    type="file"
                    accept="application/pdf"
                    className="sr-only"
                    onChange={(event) => {
                      const file = event.target.files?.[0]
                      if (!file) return
                      readFileAsDataUrl(file).then((url) => {
                        setForm((prev) => ({
                          ...prev,
                          name_blocked_resume_filename: file.name,
                          name_blocked_resume_preview_url: url,
                        }))
                      })
                    }}
                  />
                </label>
                {form.name_blocked_resume_filename && (
                  <p className="text-sm text-slate-500">{form.name_blocked_resume_filename}</p>
                )}
              </div>
            </label>

            <label className="space-y-1 text-sm font-medium text-slate-700">
              Upload a headshot / professional photo
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex cursor-pointer items-center rounded-lg bg-slate-100 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-200">
                  Choose file
                  <input
                    type="file"
                    accept="image/*"
                    className="sr-only"
                    onChange={(event) => {
                      const file = event.target.files?.[0]
                      updateField('headshot_filename', file?.name ?? '')
                    }}
                  />
                </label>
                {form.headshot_filename && (
                  <p className="text-sm text-slate-500">{form.headshot_filename}</p>
                )}
              </div>
            </label>
          </div>

          <label className="space-y-1 text-sm font-medium text-slate-700">
            Any additional comments or extenuating circumstances?
            <textarea
              value={form.additional_comments}
              onChange={(event) => updateField('additional_comments', event.target.value)}
              rows={4}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
            />
            <p className="text-xs text-slate-500">Word count: {countWords(form.additional_comments)}</p>
          </label>

          {/* Optional Demographics Section */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-5 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Demographic Information <span className="font-normal text-slate-500">(Optional)</span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Self-reported and strictly isolated from reviewers. This information is used exclusively for aggregated club reporting and never influences grading or deliberation.
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <label className="space-y-1 text-xs font-medium text-slate-700">
                School / College
                <select
                  value={form.school}
                  onChange={(event) => updateField('school', event.target.value as School)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-bruin-500"
                >
                  {(Object.keys(SCHOOL_LABELS) as School[]).map((value) => (
                    <option key={value} value={value}>
                      {SCHOOL_LABELS[value]}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1 text-xs font-medium text-slate-700">
                Gender Identity
                <select
                  value={form.gender}
                  onChange={(event) => updateField('gender', event.target.value as Gender)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-bruin-500"
                >
                  {(Object.keys(GENDER_LABELS) as Gender[]).map((value) => (
                    <option key={value} value={value}>
                      {GENDER_LABELS[value]}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1 text-xs font-medium text-slate-700">
                First-Generation College Student
                <select
                  value={form.first_gen}
                  onChange={(event) => updateField('first_gen', event.target.value as FirstGen)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-bruin-500"
                >
                  {(Object.keys(FIRST_GEN_LABELS) as FirstGen[]).map((value) => (
                    <option key={value} value={value}>
                      {FIRST_GEN_LABELS[value]}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Race & Ethnicity (select all that apply)</span>
              <div className="grid gap-2 rounded-lg border border-slate-200 bg-white p-3 sm:grid-cols-2">
                {raceEthnicityBody}
              </div>
            </div>
          </div>

          {error && <p className="text-sm text-rose-600">{error}</p>}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-bruin-600 px-4 py-2 text-sm font-medium text-white hover:bg-bruin-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting
                ? 'Saving…'
                : editing
                  ? 'Save changes'
                  : 'Submit application'}
            </button>
            <button
              type="button"
              onClick={() => navigate('/progress')}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
          </div>
        </form>
      </Card>
    </div>
  )
}
