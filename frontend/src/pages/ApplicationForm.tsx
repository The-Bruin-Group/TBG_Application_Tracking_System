import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useSession } from '../context/SessionContext'
import { createApplication, getMyApplication } from '../mock/api'
import { useAsync } from '../components/useAsync'
import { Card, SectionHeading, Spinner } from '../components/ui'
import type { Application } from '../types'

const HEAR_ABOUT_OPTIONS = [
  { value: 'friend', label: 'Friend or current member' },
  { value: 'email', label: 'Email or newsletter' },
  { value: 'social_media', label: 'Social media' },
  { value: 'class', label: 'Class or professor recommendation' },
  { value: 'other', label: 'Other' },
]

const initialFormState = {
  first_name: '',
  last_name: '',
  email: '',
  phone: '',
  grad_year: new Date().getFullYear(),
  majors: '',
  gpa: 0,
  hear_about: [] as string[],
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

function countWords(text: string) {
  return text.trim().split(/\s+/).filter(Boolean).length
}

export default function ApplicationForm() {
  const { user } = useSession()
  const navigate = useNavigate()

  const { data: existingApp, loading } = useAsync<Application | null>(
    () => getMyApplication(user.id),
    [user.id],
  )

  const [form, setForm] = useState<FormState>(initialFormState)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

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
              const next = event.target.checked
                ? [...form.hear_about, option.value]
                : form.hear_about.filter((item) => item !== option.value)
              setForm({ ...form, hear_about: next })
            }}
            className="h-4 w-4 rounded border-slate-300 text-bruin-600 focus:ring-bruin-500"
          />
          {option.label}
        </label>
      )),
    [form.hear_about],
  )

  const hasRequiredFields =
    form.first_name.trim() &&
    form.last_name.trim() &&
    form.email.trim() &&
    form.phone.trim() &&
    form.grad_year &&
    form.majors.trim() &&
    form.gpa > 0 &&
    form.why_tbg.trim().length >= 150 &&
    form.why_consulting.trim().length >= 150 &&
    form.resume_filename.trim() &&
    form.resume_preview_url.trim() &&
    form.name_blocked_resume_filename.trim() &&
    form.name_blocked_resume_preview_url.trim() &&
    form.headshot_filename.trim()

  function updateField<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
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
        last_name: form.last_name,
        email: form.email,
        phone: form.phone,
        grad_year: form.grad_year,
        major: form.majors.split(',')[0].trim() || form.majors,
        majors: form.majors,
        gpa: Number(form.gpa.toFixed(2)),
        hear_about: form.hear_about,
        why_tbg: form.why_tbg,
        why_consulting: form.why_consulting,
        additional_comments: form.additional_comments,
        resume_filename: form.resume_filename,
        resume_url: form.resume_preview_url,
        name_blocked_resume_filename: form.name_blocked_resume_filename,
        name_blocked_resume_url: form.name_blocked_resume_preview_url,
        headshot_filename: form.headshot_filename,
      }

      await createApplication(payload)
      navigate('/status')
    } catch (err) {
      setError('Unable to save your application. Please try again.')
    } finally {
      setSubmitting(false)
    }
  }

  if (loading) {
    return (
      <Card>
        <Spinner label="Loading application record" />
      </Card>
    )
  }

  if (existingApp) {
    return (
      <div className="space-y-6">
        <SectionHeading
          title="Application submitted"
          subtitle="Your application has been received and cannot be edited."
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
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Graduation year</p>
              <p className="mt-1 text-sm text-slate-700">{existingApp.grad_year}</p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Major(s)</p>
              <p className="mt-1 text-sm text-slate-700">{existingApp.majors ?? existingApp.major}</p>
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
                Why are you interested in joining The Bruin Group?
              </p>
              <p className="mt-1 text-sm text-slate-700 whitespace-pre-wrap">
                {existingApp.responses.find((r) => r.prompt_id === 'why')?.answer ?? 'Not available'}
              </p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Why Consulting?</p>
              <p className="mt-1 text-sm text-slate-700 whitespace-pre-wrap">
                {existingApp.responses.find((r) => r.prompt_id === 'impact')?.answer ?? 'Not available'}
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
        title="Submit your application"
        subtitle="All fields below are saved to your profile."
      />

      <p className="max-w-2xl text-sm text-slate-600">
        Welcome to the Bruin Group application. Complete the fields below and attach the requested files — once you submit, your application becomes read-only.
      </p>

      <Card className="px-6 py-6">
        <form className="space-y-6" onSubmit={handleSubmit}>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="space-y-1 text-sm font-medium text-slate-700">
              First name
              <input
                value={form.first_name}
                onChange={(event) => updateField('first_name', event.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500"
              />
            </label>
            <label className="space-y-1 text-sm font-medium text-slate-700">
              Last name
              <input
                value={form.last_name}
                onChange={(event) => updateField('last_name', event.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500"
              />
            </label>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <label className="space-y-1 text-sm font-medium text-slate-700">
              Email
              <input
                type="email"
                value={form.email}
                onChange={(event) => updateField('email', event.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500"
              />
            </label>
            <label className="space-y-1 text-sm font-medium text-slate-700">
              Phone number
              <input
                value={form.phone}
                onChange={(event) => updateField('phone', event.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500"
              />
            </label>
            <label className="space-y-1 text-sm font-medium text-slate-700">
              Grad year
              <input
                type="number"
                min={2024}
                value={form.grad_year}
                onChange={(event) => updateField('grad_year', Number(event.target.value))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500"
              />
            </label>
          </div>

          <label className="space-y-1 text-sm font-medium text-slate-700">
            Major(s) / Pre-major(s)
            <input
              value={form.majors}
              onChange={(event) => updateField('majors', event.target.value)}
              placeholder="e.g. Business Economics, Computer Science"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500"
            />
          </label>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="space-y-1 text-sm font-medium text-slate-700">
              Overall college GPA
              <input
                type="number"
                step="0.01"
                min="0"
                max="4"
                value={form.gpa}
                onChange={(event) => updateField('gpa', Number(event.target.value))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500"
              />
            </label>
            <div className="space-y-1 text-sm font-medium text-slate-700">
              How did you hear about The Bruin Group?
              <div className="grid gap-2 rounded-lg border border-slate-200 bg-slate-50 p-4">
                {hearAboutBody}
              </div>
            </div>
          </div>

          <label className="space-y-1 text-sm font-medium text-slate-700">
            Why are you interested in joining The Bruin Group? (150-250 words)
            <textarea
              value={form.why_tbg}
              onChange={(event) => updateField('why_tbg', event.target.value)}
              rows={6}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500"
            />
            <p className="text-xs text-slate-500">Word count: {countWords(form.why_tbg)}</p>
          </label>

          <label className="space-y-1 text-sm font-medium text-slate-700">
            Why Consulting? (150-250 words)
            <textarea
              value={form.why_consulting}
              onChange={(event) => updateField('why_consulting', event.target.value)}
              rows={6}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500"
            />
            <p className="text-xs text-slate-500">Word count: {countWords(form.why_consulting)}</p>
          </label>

          <div className="grid gap-4 sm:grid-cols-2">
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
          </div>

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

          <label className="space-y-1 text-sm font-medium text-slate-700">
            Any additional comments or extenuating circumstances?
            <textarea
              value={form.additional_comments}
              onChange={(event) => updateField('additional_comments', event.target.value)}
              rows={4}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500"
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
              Submit application
            </button>
            <button
              type="button"
              onClick={() => navigate('/status')}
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
