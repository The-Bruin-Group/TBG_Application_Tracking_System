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

const LINK = 'min-h-11 cursor-pointer text-base font-semibold text-bruin-700 hover:underline hover:underline-offset-4'

/** What each mode says, and the one other place it leads. */
const SCREENS: Record<Mode, { title: string; text: string; submit: string; other: { before: string; label: string; mode: Mode } }> = {
  signin: {
    title: 'Sign in',
    text: 'Apply, or pick up where you left off.',
    submit: 'Sign in',
    other: { before: 'New here?', label: 'Create an account', mode: 'signup' },
  },
  signup: {
    title: 'Create your account',
    text: 'You’ll use it to apply and follow your progress.',
    submit: 'Create account',
    other: { before: 'Already have an account?', label: 'Sign in', mode: 'signin' },
  },
  forgot: {
    title: 'Reset your password',
    text: 'We’ll email you a link to choose a new one.',
    submit: 'Send reset link',
    other: { before: 'Remember your password?', label: 'Back to sign in', mode: 'signin' },
  },
  recovery: {
    title: 'Choose a new password',
    text: 'You’ll use it the next time you sign in.',
    submit: 'Update password',
    other: { before: '', label: 'Back to sign in', mode: 'signin' },
  },
}

const FIELD =
  'w-full rounded-lg border border-slate-400 bg-white px-4 py-3 text-base text-slate-900 outline-none transition-colors placeholder:text-slate-500 focus:border-bruin-600 focus:ring-1 focus:ring-bruin-600'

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
      <div className="w-full max-w-lg rounded-3xl bg-white px-6 py-9 sm:px-12 sm:py-11">
        <div className="flex flex-col items-center text-center">
          <Logo className="w-44" />
          <h1 className="mt-7 text-[28px] font-semibold leading-9 tracking-tight text-slate-900">{screen.title}</h1>
          <p className="mt-2 text-base text-slate-600">{screen.text}</p>
        </div>

        <form onSubmit={handleSubmit} className="mt-8 flex flex-col gap-6">
          {error && (
            <p role="alert" className="rounded-lg bg-danger-bg px-4 py-3 text-base text-danger-fg">
              {error}
            </p>
          )}
          {notice && (
            <p role="status" className="rounded-lg bg-info-bg px-4 py-3 text-base text-info-fg">
              {notice}
            </p>
          )}

          {mode === 'signup' && (
            <div className="grid gap-6 sm:grid-cols-2 sm:gap-4">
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
                <p id="password-rule" className="mt-1.5 text-base text-slate-600">
                  At least 6 characters.
                </p>
              )}
              <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4">
                <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-base text-slate-700">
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

          <Button type="submit" size="lg" disabled={busy} className="min-h-13 w-full rounded-full! text-base!">
            {busy ? 'Working…' : screen.submit}
          </Button>
          <p className="-mt-2 text-center text-base text-slate-600">
            {screen.other.before}{' '}
            <button type="button" onClick={() => goTo(screen.other.mode)} className={LINK}>
              {screen.other.label}
            </button>
          </p>
        </form>
      </div>
    </main>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-2">
      <span className="text-base font-medium text-slate-800">{label}</span>
      {children}
    </label>
  )
}
