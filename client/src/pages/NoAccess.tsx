import { useState } from 'react'
import { useAuthedSession } from '../context/SessionContext'
import { Button, Card } from '../components/ui'

/**
 * Where a signed-in account without a club role lands.
 *
 * Applicants apply through the Google Form and never sign in here, so an
 * `applicant` account is simply staff who have not been promoted yet (or a
 * student who found the page). There is nothing for them to see until an admin
 * raises their role on the Team screen.
 */
export default function NoAccess() {
  const { user, signOut } = useAuthedSession()
  const [busy, setBusy] = useState(false)

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <Card className="w-full max-w-md">
        <div className="space-y-4 p-6 sm:p-8">
          <h1 className="text-xl font-semibold text-slate-900">No staff access yet</h1>
          <p className="text-sm text-slate-600">
            You're signed in as <span className="font-medium text-slate-800">{user.email}</span>,
            but this account hasn't been given a club role. Ask a TBG admin to add you from the
            Team screen, then sign in again.
          </p>
          <p className="text-sm text-slate-600">
            Applying to The Bruin Group? Applications are submitted through the Google Form, not
            this site.
          </p>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              await signOut()
            }}
          >
            Sign out
          </Button>
        </div>
      </Card>
    </div>
  )
}
