import { useState, useEffect, type ReactNode } from 'react'
import { useSession } from '../context/SessionContext'
import Logo from '../components/Logo'
import { Button } from '../components/ui'

/**
 * The only screen an unauthenticated visitor can reach.
 *
 * Signing up here always produces an applicant account. Club roles are granted
 * afterwards by an admin promoting the account from the Team screen — so a UCLA
 * student who finds this page and registers sees nothing but their own application.
 */

type Mode = 'signin' | 'signup' | 'forgot' | 'recovery'

const LINK = 'min-h-11 cursor-pointer text-sm font-semibold text-bruin-700 hover:underline hover:underline-offset-4'

/** What each mode says, and the one other place its quiet button leads. */
const SCREENS: Record<Mode, { title: string; text: string; submit: string; other: { label: string; mode: Mode } }> = {
  signin: {
    title: 'Sign in',
    text: 'Apply, or pick up where you left off.',
    submit: 'Sign in',
    other: { label: 'Create an account', mode: 'signup' },
  },
  signup: {
    title: 'Create your account',
    text: 'You’ll use it to apply and follow your progress.',
    submit: 'Create account',
    other: { label: 'Sign in instead', mode: 'signin' },
  },
  forgot: {
    title: 'Reset your password',
    text: 'We’ll email you a link to choose a new one.',
    submit: 'Send reset link',
    other: { label: 'Back to sign in', mode: 'signin' },
  },
  recovery: {
    title: 'Choose a new password',
    text: 'You’ll use it the next time you sign in.',
    submit: 'Update password',
    other: { label: 'Back to sign in', mode: 'signin' },
  },
}

const FIELD =
  'w-full rounded-lg border border-slate-400 bg-white px-3.5 py-3 text-base text-slate-900 outline-none transition-colors placeholder:text-slate-500 focus:border-bruin-600 focus:ring-1 focus:ring-bruin-600'

export default function Login() {
  const { signIn, signUp, resetPassword, updatePassword, isPasswordRecovery } = useSession()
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
  const [showPassword, setShowPassword] = useState(false)

  // Switch to recovery mode automatically if coming from a password reset link
  useEffect(() => {
    if (isPasswordRecovery) {
      setMode('recovery')
      setError(null)
      setNotice(null)
    }
  }, [isPasswordRecovery])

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
    } else if (mode === 'signup') {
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
    } else if (mode === 'forgot') {
      const { error } = await resetPassword(form.email)
      if (error) {
        setError(error)
      } else {
        setNotice(`Password reset link sent to ${form.email.trim()} if an account exists.`)
      }
    } else if (mode === 'recovery') {
      const { error } = await updatePassword(form.password)
      if (error) {
        setError(error)
      } else {
        setNotice('Password updated successfully. You can now sign in with your new password.')
        setMode('signin')
      }
    }

    setBusy(false)
  }

  function goTo(next: Mode) {
    setMode(next)
    setError(null)
    setNotice(null)
    setShowPassword(false)
  }

  const screen = SCREENS[mode]

  return (
    <main className="flex min-h-screen items-center justify-center bg-bruin-50 p-4">
      <div className="grid w-full max-w-md gap-7 rounded-3xl bg-white p-7 sm:p-10 lg:max-w-4xl lg:grid-cols-2 lg:gap-14 lg:p-12">
        <div>
          <Logo className="w-40 lg:w-52" />
          <h1 className="mt-7 text-3xl font-semibold tracking-tight text-slate-900 lg:mt-9 lg:text-4xl">{screen.title}</h1>
          <p className="mt-2 text-base text-slate-600 lg:mt-3">{screen.text}</p>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-5 lg:pt-2">
          {error && (
            <p role="alert" className="rounded-lg bg-danger-bg px-3.5 py-3 text-sm text-danger-fg">
              {error}
            </p>
          )}
          {notice && (
            <p role="status" className="rounded-lg bg-info-bg px-3.5 py-3 text-sm text-info-fg">
              {notice}
            </p>
          )}

          {mode === 'signup' && (
            <div className="grid grid-cols-2 gap-3">
              <Field label="First name">
                <input required autoComplete="given-name" value={form.firstName} onChange={set('firstName')} className={FIELD} />
              </Field>
              <Field label="Last name">
                <input required autoComplete="family-name" value={form.lastName} onChange={set('lastName')} className={FIELD} />
              </Field>
            </div>
          )}

          {mode !== 'recovery' && (
            <Field label="Email">
              <input
                required
                type="email"
                autoComplete="email"
                value={form.email}
                onChange={set('email')}
                placeholder="you@ucla.edu"
                className={FIELD}
              />
            </Field>
          )}

          {mode !== 'forgot' && (
            <div>
              <Field label={mode === 'recovery' ? 'New password' : 'Password'}>
                <input
                  required
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                  aria-describedby={mode === 'signin' ? undefined : 'password-rule'}
                  value={form.password}
                  onChange={set('password')}
                  className={FIELD}
                />
              </Field>
              {mode !== 'signin' && (
                <p id="password-rule" className="mt-1.5 text-sm text-slate-600">
                  At least 6 characters.
                </p>
              )}
              <div className="mt-1 flex flex-wrap items-center justify-between gap-x-4">
                <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    checked={showPassword}
                    onChange={(event) => setShowPassword(event.target.checked)}
                    className="h-4 w-4 accent-bruin-700"
                  />
                  Show password
                </label>
                {mode === 'signin' && (
                  <button type="button" onClick={() => goTo('forgot')} className={LINK}>
                    Forgot password?
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="mt-1 flex flex-wrap items-center justify-between gap-3 lg:mt-auto">
            <button type="button" onClick={() => goTo(screen.other.mode)} className={LINK}>
              {screen.other.label}
            </button>
            <Button type="submit" size="lg" disabled={busy} className="min-h-11 rounded-full! px-6!">
              {busy ? 'Working…' : screen.submit}
            </Button>
          </div>
        </form>
      </div>
    </main>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-sm font-medium text-slate-700">{label}</span>
      {children}
    </label>
  )
}
