import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuthedSession } from '../context/SessionContext'
import { createApplication, getCycle, getMyApplication, updateApplication } from '../mock/api'
import { PROMPTS } from '../mock/data'
import { useAsync } from '../components/useAsync'
import { Card, EmptyState, SectionHeading, Spinner } from '../components/ui'
import {
  HEAR_ABOUT_LABELS,
  STANDING_LABELS,
  type Application,
  type HearAbout,
  type Standing,
} from '../types'

// Derived from the canonical label map in types, so the option values, labels,
// and order have a single source of truth shared with anything that displays them.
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
  grad_year: new Date().getFullYear(),
  standing: '' as Standing | '',
  majors: '',
  minor: '',
  gpa: 0,
  hear_about: [] as HearAbout[],
  why_tbg: '',
  why_consulting: '',
  additional_comments: '',
  resume_filename: '',
  resume_preview_url: '',
  name_blocked_resume_filename: '',
  name_blocked_resume_preview_url: '',
  headshot_filename: '',
}

type FormState = typeof initialFormState

/**
 * Counts words the way an applicant would: a token needs at least one letter or
 * digit, so a stray em-dash or bullet doesn't inflate the total. Strips
 * zero-width characters that paste in from Google Docs / Word (which the naive
 * `\s+` split misses, silently merging two words into one).
 *
 * NOTE: the FastAPI backend must count with this exact definition, or an
 * applicant can see "212 words" here and be rejected server-side.
 */
function countWords(text: string): number {
  const cleaned = text.normalize('NFC').replace(/[\u200B-\u200D\uFEFF]/g, '')
  return (cleaned.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) ?? []).length
}

export default function ApplicationForm() {
  const { user } = useAuthedSession()
  const navigate = useNavigate()

  const { data: existingApp, loading } = useAsync<Application | null>(
    () => getMyApplication(user.id),
    [user.id],
  )
  const { data: cycle, loading: cycleLoading } = useAsync(getCycle, [])

  const [form, setForm] = useState<FormState>(initialFormState)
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
    setForm({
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
      why_tbg: existingApp.responses.find((r) => r.prompt_id === 'why_tbg')?.answer ?? '',
      why_consulting:
        existingApp.responses.find((r) => r.prompt_id === 'why_consulting')?.answer ?? '',
      additional_comments: existingApp.additional_comments ?? '',
      resume_filename: existingApp.resume_filename ?? '',
      resume_preview_url: existingApp.resume_url ?? '',
      name_blocked_resume_filename: existingApp.name_blocked_resume_filename ?? '',
      name_blocked_resume_preview_url: existingApp.name_blocked_resume_url ?? '',
      headshot_filename: existingApp.headshot_filename ?? '',
    })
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
            // Functional update on purpose. Spreading the captured `form` here
            // was a real bug: this memo only re-runs when hear_about changes, so
            // ticking a box after typing a name would write back the form as it
            // was *before* the name was typed and silently discard it.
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

  // useMemo so typing in other fields doesn't re-run the counter, and a huge
  // paste is measured once rather than on every keystroke.
  const whyTbgWords = useMemo(() => countWords(form.why_tbg), [form.why_tbg])
  const whyConsultingWords = useMemo(() => countWords(form.why_consulting), [form.why_consulting])
  const WORD_MAX = 250
  // Enforced on submit: each essay needs at least one word and no more than WORD_MAX.
  const essayValid = (n: number) => n >= 1 && n <= WORD_MAX
  const withinMax = (n: number) => n <= WORD_MAX

  const hasRequiredFields =
    form.first_name.trim() &&
    form.last_name.trim() &&
    form.email.trim() &&
    form.phone.trim() &&
    form.grad_year &&
    form.standing &&
    form.majors.trim() &&
    form.gpa > 0 &&
    essayValid(whyTbgWords) &&
    essayValid(whyConsultingWords) &&
    form.resume_filename.trim() &&
    form.resume_preview_url.trim() &&
    form.name_blocked_resume_filename.trim() &&
    form.name_blocked_resume_preview_url.trim() &&
    form.headshot_filename.trim()

  function 
  updateField<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  async function handleSubmit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)

    if (!hasRequiredFields) {
      setError('Please complete every required field before submitting.')
      return
    }

    setSubmitting(true)
    try {
      const payload = {
        applicant_id: user.id,
        first_name: form.first_name,
        middle_name: form.middle_name,
        last_name: form.last_name,
        email: form.email,
        phone: form.phone,
        grad_year: form.grad_year,
        standing: form.standing || undefined,
        major: form.majors.split(',')[0].trim() || form.majors,
        majors: form.majors,
        minor: form.minor,
        gpa: Number(form.gpa.toFixed(2)),
        gpa_type: isHsGpa ? ('high_school' as const) : ('college' as const),
        hear_about: form.hear_about,
        // Passed as structured responses so both create and update write the
        // same shape the grading screens read from.
        responses: [
          { prompt_id: PROMPTS[0].id, prompt: PROMPTS[0].prompt, answer: form.why_tbg },
          { prompt_id: PROMPTS[1].id, prompt: PROMPTS[1].prompt, answer: form.why_consulting },
        ],
        additional_comments: form.additional_comments,
        resume_filename: form.resume_filename,
        resume_url: form.resume_preview_url,
        name_blocked_resume_filename: form.name_blocked_resume_filename,
        name_blocked_resume_url: form.name_blocked_resume_preview_url,
        headshot_filename: form.headshot_filename,
      }

      if (existingApp) {
        await updateApplication(existingApp.id, payload)
      } else {
        await createApplication(payload)
      }
      navigate('/progress')
    } catch (err) {
      // Show what actually went wrong. "Please try again" on a validation
      // failure just sends someone round the same loop.
      setError(
        err instanceof Error && err.message
          ? `Could not save your application: ${err.message}`
          : 'Could not save your application. Check your connection and try again.',
      )
    } finally {
      setSubmitting(false)
    }
  }

  if (loading || cycleLoading) {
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
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Why The Bruin Group?
              </p>
              <p className="mt-1 text-sm text-slate-700 whitespace-pre-wrap">
                {existingApp.responses.find((r) => r.prompt_id === 'why_tbg')?.answer ?? 'Not available'}
              </p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Why Consulting?</p>
              <p className="mt-1 text-sm text-slate-700 whitespace-pre-wrap">
                {existingApp.responses.find((r) => r.prompt_id === 'why_consulting')?.answer ?? 'Not available'}
              </p>
            </div>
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
                max="4"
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

          <label className="space-y-1 text-sm font-medium text-slate-700">
            Why The Bruin Group? (150–250 words)
            <textarea
              value={form.why_tbg}
              onChange={(event) => updateField('why_tbg', event.target.value)}
              rows={6}
              maxLength={5000}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
            />
            <p
              aria-live="polite"
              className={`text-xs ${withinMax(whyTbgWords) ? 'text-slate-500' : 'text-rose-600'}`}
            >
              {whyTbgWords} / {WORD_MAX} words{whyTbgWords > WORD_MAX ? ' · over the limit' : ''}
            </p>
          </label>

          <label className="space-y-1 text-sm font-medium text-slate-700">
            Why Consulting? (150–250 words)
            <textarea
              value={form.why_consulting}
              onChange={(event) => updateField('why_consulting', event.target.value)}
              rows={6}
              maxLength={5000}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
            />
            <p
              aria-live="polite"
              className={`text-xs ${withinMax(whyConsultingWords) ? 'text-slate-500' : 'text-rose-600'}`}
            >
              {whyConsultingWords} / {WORD_MAX} words{whyConsultingWords > WORD_MAX ? ' · over the limit' : ''}
            </p>
          </label>

          <div className="grid gap-20 sm:grid-cols-3 pt-4">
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
