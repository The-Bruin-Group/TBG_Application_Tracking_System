import { useState, useEffect, useId, type InputHTMLAttributes, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useSession } from '../context/SessionContext'
import LogoMark from '../components/LogoMark'
import { Button } from '../components/ui'

/**
 * The only screen an unauthenticated visitor can reach, besides the privacy policy.
 *
 * Signing up here always produces an applicant account. Club roles are granted
 * afterwards by an admin promoting the account from the Team screen — so a UCLA
 * student who finds this page and registers sees nothing but their own application.
 */

type Mode = 'signin' | 'signup' | 'forgot' | 'recovery'

const LINK = 'min-h-11 cursor-pointer text-base font-semibold text-bruin-700 hover:underline hover:underline-offset-4'

/** What each mode says, and the one other place it leads. */
const SCREENS: Record<Mode, { title: string; text?: string; submit: string; other: { before: string; label: string; mode: Mode } }> = {
  signin: {
    title: 'Sign in',
    submit: 'Sign in',
    other: { before: 'Don’t have an account?', label: 'Create one', mode: 'signup' },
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
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const justDeleted = searchParams.has('deleted')
  const [notice, setNotice] = useState<string | null>(justDeleted ? 'Your account was deleted.' : null)
  const [busy, setBusy] = useState(false)
  const [showPassword, setShowPassword] = useState(false)

  // Said once: a refresh or a bookmark doesn't repeat it.
  useEffect(() => {
    if (justDeleted) navigate('/login', { replace: true })
  }, [justDeleted, navigate])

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
        setShowPassword(false)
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
        setShowPassword(false)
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
    <main className="flex min-h-screen flex-col items-center justify-center bg-page px-4 py-8">
      <div className="flex items-center gap-4">
        <LogoMark className="h-16 w-16 dark:w-20" />
        <p className="text-2xl font-semibold text-slate-900">The Bruin Group</p>
      </div>
      <p className="mt-3 text-xl font-medium text-slate-600">Application Tracking System</p>

      <form onSubmit={handleSubmit} className="mt-8 flex w-full max-w-md flex-col gap-5 rounded-2xl bg-card px-6 py-8 sm:px-10 sm:py-9">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">{screen.title}</h1>
          {screen.text && <p className="mt-1.5 text-base text-slate-600">{screen.text}</p>}
        </div>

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
          <>
            <Field label="First name" required autoComplete="given-name" value={form.firstName} onChange={set('firstName')} />
            <Field label="Last name" required autoComplete="family-name" value={form.lastName} onChange={set('lastName')} />
          </>
        )}

        {mode !== 'recovery' && (
          <Field label="Email" required type="email" autoComplete="email" value={form.email} onChange={set('email')} />
        )}

        {mode !== 'forgot' && (
          <div>
            <Field
              label={mode === 'recovery' ? 'New password' : 'Password'}
              required
              type={showPassword ? 'text' : 'password'}
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
              aria-describedby={mode === 'signin' ? undefined : 'password-rule'}
              value={form.password}
              onChange={set('password')}
            >
              <button
                type="button"
                aria-label="Show password"
                aria-pressed={showPassword}
                onClick={() => setShowPassword((shown) => !shown)}
                className="absolute right-1.5 top-1.5 flex h-11 w-11 cursor-pointer items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100"
              >
                <EyeIcon off={showPassword} />
              </button>
            </Field>
            {mode !== 'signin' && (
              <p id="password-rule" className="mt-1.5 text-base text-slate-600">
                At least 6 characters.
              </p>
            )}
          </div>
        )}

        <Button type="submit" size="lg" disabled={busy} className="mt-1 min-h-13 w-full text-base!">
          {busy ? 'Working…' : screen.submit}
        </Button>

        <div className="flex flex-col items-center text-center text-base text-slate-600">
          {mode === 'signin' && (
            <button type="button" onClick={() => goTo('forgot')} className={LINK}>
              Forgot password?
            </button>
          )}
          <p>
            {screen.other.before}{' '}
            <button type="button" onClick={() => goTo(screen.other.mode)} className={LINK}>
              {screen.other.label}
            </button>
          </p>
        </div>
      </form>
      <Link to="/privacy" className="mt-4 inline-flex min-h-11 items-center text-sm text-slate-600 underline underline-offset-4 hover:text-slate-900">
        Privacy policy
      </Link>
    </main>
  )
}

/**
 * A field whose label sits inside it while it is empty, and moves up onto the
 * border once it is focused or filled, so it can always be read. The single-space
 * placeholder is what lets CSS tell empty from filled. A browser filling in a
 * saved password counts as filled before React hears about it.
 */
function Field({ label, children, ...input }: { label: string; children?: ReactNode } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId()
  return (
    <div className="relative">
      <input
        {...input}
        id={id}
        placeholder=" "
        className={`peer h-14 w-full rounded-lg border border-slate-400 bg-field pl-4 text-base text-slate-900 outline-none transition-colors focus:border-bruin-600 focus:ring-1 focus:ring-bruin-600 ${children ? 'pr-14' : 'pr-4'}`}
      />
      <label
        htmlFor={id}
        className="pointer-events-none absolute -top-2.5 left-3 bg-linear-to-b from-card from-55% to-field to-55% px-1 text-xs font-medium text-slate-600 transition-all peer-focus:text-bruin-700 peer-[:placeholder-shown:not(:focus):not(:autofill)]:top-4 peer-[:placeholder-shown:not(:focus):not(:autofill)]:text-base peer-[:placeholder-shown:not(:focus):not(:autofill)]:font-normal peer-[:placeholder-shown:not(:focus):not(:autofill)]:bg-none"
      >
        {label}
      </label>
      {children}
    </div>
  )
}

function EyeIcon({ off }: { off: boolean }) {
  return (
    <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="3" />
      {off && <path d="M4 20L20 4" />}
    </svg>
  )
}
