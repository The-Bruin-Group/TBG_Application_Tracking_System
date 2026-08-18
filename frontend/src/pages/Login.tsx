import { useState } from 'react'
import { useSession } from '../context/SessionContext'

/**
 * The only screen an unauthenticated visitor can reach.
 *
 * Signing up here always produces an applicant account. Club roles come from
 * `staff_allowlist`, assigned by the database at signup — so a UCLA student who
 * finds this page and registers sees nothing but their own application.
 */

type Mode = 'signin' | 'signup'

export default function Login() {
  const { signIn, signUp } = useSession()
  const [mode, setMode] = useState<Mode>('signin')
  const [form, setForm] = useState({
    email: '',
    password: '',
    firstName: '',
    lastName: '',
  })
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const set = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement>) =>
    setForm((prev) => ({ ...prev, [key]: event.target.value }))

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    setNotice(null)
    setBusy(true)

    if (mode === 'signin') {
      const { error } = await signIn(form.email, form.password)
      if (error) setError(error)
    } else {
      const { error, needsConfirmation } = await signUp({
        email: form.email,
        password: form.password,
        firstName: form.firstName,
        lastName: form.lastName,
      })
      if (error) setError(error)
      else if (needsConfirmation) {
        setNotice(`Check ${form.email.trim()} for a confirmation link, then sign in.`)
        setMode('signin')
      }
    }

    setBusy(false)
  }

  const field =
    'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none placeholder:text-slate-400 focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500'

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center gap-3 text-center">
          <img src="/tbg-bear.png" alt="" className="h-12 w-12" />
          <div>
            <h1 className="text-lg font-semibold text-slate-900">The Bruin Group</h1>
            <p className="text-sm text-slate-500">Applicant Tracking System</p>
          </div>
        </div>

        <form
          onSubmit={handleSubmit}
          className="flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
        >
          <div className="flex rounded-lg bg-slate-100 p-0.5 text-sm font-medium">
            {(['signin', 'signup'] as Mode[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setMode(m)
                  setError(null)
                  setNotice(null)
                }}
                className={`flex-1 rounded-md px-3 py-1.5 transition ${
                  mode === m ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'
                }`}
              >
                {m === 'signin' ? 'Sign in' : 'Create account'}
              </button>
            ))}
          </div>

          {mode === 'signup' && (
            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-slate-600">First name</span>
                <input required value={form.firstName} onChange={set('firstName')} className={field} />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-slate-600">Last name</span>
                <input required value={form.lastName} onChange={set('lastName')} className={field} />
              </label>
            </div>
          )}

          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-slate-600">Email</span>
            <input
              required
              type="email"
              autoComplete="email"
              value={form.email}
              onChange={set('email')}
              placeholder="you@ucla.edu"
              className={field}
            />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-slate-600">Password</span>
            <input
              required
              type="password"
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
              value={form.password}
              onChange={set('password')}
              className={field}
            />
          </label>

          {error && (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
          )}
          {notice && (
            <p className="rounded-lg bg-gold-100 px-3 py-2 text-sm text-slate-700">{notice}</p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-bruin-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-bruin-700 disabled:opacity-60"
          >
            {busy ? 'Working…' : mode === 'signin' ? 'Sign in' : 'Create account'}
          </button>

          {mode === 'signup' && (
            <p className="text-xs leading-relaxed text-slate-500">
              Creating an account here lets you submit and track an application. Club
              access is granted separately by an admin.
            </p>
          )}
        </form>
      </div>
    </div>
  )
}
