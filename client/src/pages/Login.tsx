import { useState, useEffect } from 'react'
import { useSession } from '../context/SessionContext'
import { Button } from '../components/ui'

/**
 * The only screen an unauthenticated visitor can reach.
 *
 * Signing up here always produces an applicant account. Club roles are granted
 * afterwards by an admin promoting the account from the Team screen — so a UCLA
 * student who finds this page and registers sees nothing but their own application.
 */

type Mode = 'signin' | 'signup' | 'forgot' | 'recovery'

export default function Login() {
  const { signIn, signUp, resetPassword, updatePassword, isPasswordRecovery } = useSession()
  const [mode, setMode] = useState<Mode>('signin')
  const [form, setForm] = useState({
    email: '',
    password: '',
    firstName: '',
    lastName: '',
    uclaUid: '',
  })
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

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
        uclaUid: form.uclaUid,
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

  const field =
    'w-full rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-800 outline-none placeholder:text-slate-400 focus:border-bruin-500 transition-colors'

  return (
    <div className="flex min-h-screen items-center justify-center bg-bruin-50 px-4 py-12">
      <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-7 shadow-sm">
        {/* Centered TBG Logo on dark blue background in a box per style guide */}
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-bruin-800 shadow-sm">
            <img src="/tbg-bear.png" alt="The Bruin Group" className="h-8 w-8 object-contain" />
          </div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-black">
            {mode === 'signin'
              ? 'Sign In'
              : mode === 'signup'
              ? 'Create Account'
              : mode === 'forgot'
              ? 'Reset Password'
              : 'Set New Password'}
          </h1>
          <p className="mt-1.5 text-xs text-slate-500">
            {mode === 'signin'
              ? 'Log into your account to continue to the TBG recruitment platform.'
              : mode === 'signup'
              ? 'Create an account to submit and track your application.'
              : mode === 'forgot'
              ? 'Enter your email to receive password reset instructions.'
              : 'Enter a new password for your account.'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          {mode === 'signup' && (
            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1.5">
                <span className="text-[12.5px] font-semibold text-slate-700">First name</span>
                <input
                  required
                  value={form.firstName}
                  onChange={set('firstName')}
                  placeholder="First"
                  className={field}
                />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="text-[12.5px] font-semibold text-slate-700">Last name</span>
                <input
                  required
                  value={form.lastName}
                  onChange={set('lastName')}
                  placeholder="Last"
                  className={field}
                />
              </label>
            </div>
          )}

          {mode === 'signup' && (
            <label className="flex flex-col gap-1.5">
              <span className="text-[12.5px] font-semibold text-slate-700">UCLA UID</span>
              <input
                required
                value={form.uclaUid}
                onChange={set('uclaUid')}
                pattern="[0-9]{9}"
                title="Must be your 9-digit UCLA UID"
                placeholder="000000000"
                className={field}
              />
            </label>
          )}

          {mode !== 'recovery' && (
            <label className="flex flex-col gap-1.5">
              <span className="text-[12.5px] font-semibold text-slate-700">Email</span>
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
          )}

          {mode !== 'forgot' && (
            <label className="flex flex-col gap-1.5">
              <span className="text-[12.5px] font-semibold text-slate-700">
                {mode === 'recovery' ? 'New password' : 'Password'}
              </span>
              <input
                required
                type="password"
                autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                value={form.password}
                onChange={set('password')}
                placeholder="Password"
                className={field}
              />
            </label>
          )}

          {error && (
            <div className="rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-xs font-medium text-danger-fg">
              {error}
            </div>
          )}
          {notice && (
            <div className="rounded-lg border border-info/30 bg-info-bg px-3 py-2 text-xs font-medium text-info-fg">
              {notice}
            </div>
          )}

          <Button type="submit" disabled={busy} className="w-full mt-1">
            {busy
              ? 'Working…'
              : mode === 'signin'
              ? 'Sign in'
              : mode === 'signup'
              ? 'Create account'
              : mode === 'forgot'
              ? 'Send reset link'
              : 'Update password'}
          </Button>

          {/* Under-button navigation options */}
          {mode === 'signin' && (
            <div className="mt-1 flex flex-col items-center gap-2 pt-1 text-center">
              <button
                type="button"
                onClick={() => {
                  setMode('forgot')
                  setError(null)
                  setNotice(null)
                }}
                className="text-xs font-medium text-slate-500 transition hover:text-slate-800"
              >
                Forgot password?
              </button>
              <div className="text-xs text-slate-600">
                <span>New user? </span>
                <button
                  type="button"
                  onClick={() => {
                    setMode('signup')
                    setError(null)
                    setNotice(null)
                  }}
                  className="font-semibold text-bruin-700 transition hover:text-bruin-900 hover:underline"
                >
                  Create an account
                </button>
              </div>
            </div>
          )}

          {mode === 'signup' && (
            <div className="mt-1 flex flex-col items-center gap-2 pt-1 text-center">
              <div className="text-xs text-slate-600">
                <span>Already have an account? </span>
                <button
                  type="button"
                  onClick={() => {
                    setMode('signin')
                    setError(null)
                    setNotice(null)
                  }}
                  className="font-semibold text-bruin-700 transition hover:text-bruin-900 hover:underline"
                >
                  Sign in
                </button>
              </div>
            </div>
          )}

          {mode === 'forgot' && (
            <div className="mt-1 text-center text-xs text-slate-600 pt-1">
              <span>Remember your password? </span>
              <button
                type="button"
                onClick={() => {
                  setMode('signin')
                  setError(null)
                  setNotice(null)
                }}
                className="font-semibold text-bruin-700 transition hover:text-bruin-900 hover:underline"
              >
                Back to sign in
              </button>
            </div>
          )}

          {mode === 'recovery' && (
            <div className="mt-1 text-center text-xs text-slate-600 pt-1">
              <button
                type="button"
                onClick={() => {
                  setMode('signin')
                  setError(null)
                  setNotice(null)
                }}
                className="font-semibold text-bruin-700 transition hover:text-bruin-900 hover:underline"
              >
                Back to sign in
              </button>
            </div>
          )}
        </form>
      </div>
    </div>
  )
}
