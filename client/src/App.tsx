import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import AppLayout from './components/AppLayout'
import { useSession } from './context/SessionContext'
import type { Role } from './types'
import { LoadError, Spinner } from './components/ui'

const AdminHome = lazy(() => import('./pages/AdminHome'))
const Applicants = lazy(() => import('./pages/Applicants'))
const CheckIn = lazy(() => import('./pages/CheckIn'))
const ApplicationDesigner = lazy(() => import('./pages/ApplicationDesigner'))
const EmailTemplates = lazy(() => import('./pages/EmailTemplates'))
const Login = lazy(() => import('./pages/Login'))
const ApplicationForm = lazy(() => import('./pages/ApplicationForm'))
const ApplicantProgress = lazy(() => import('./pages/ApplicantProgress'))
const ApplicationCompare = lazy(() => import('./pages/ApplicationCompare'))
const ApplicationRankings = lazy(() => import('./pages/ApplicationRankings'))
const Cycles = lazy(() => import('./pages/Cycles'))
const Deliberation = lazy(() => import('./pages/Deliberation'))
const GradingScreen = lazy(() => import('./pages/GradingScreen'))
const Groups = lazy(() => import('./pages/Groups'))
const InterviewPickup = lazy(() => import('./pages/InterviewPickup'))
const Interviews = lazy(() => import('./pages/Interviews'))
const Sessions = lazy(() => import('./pages/Sessions'))
const MemberHome = lazy(() => import('./pages/MemberHome'))
const Scoreboard = lazy(() => import('./pages/Scoreboard'))
const Team = lazy(() => import('./pages/Team'))
const Help = lazy(() => import('./pages/Help'))
const Settings = lazy(() => import('./pages/Settings'))
const Privacy = lazy(() => import('./pages/Privacy'))

/** Landing route for each role — also where we bounce anyone who wanders. */
const HOME_BY_ROLE: Record<Role, string> = {
  admin: '/home',
  member: '/member',
  applicant: '/progress',
}

function PageLoading() {
  return (
    <div className="flex min-h-[50vh] items-center justify-center p-8">
      <Spinner label="Loading page" />
    </div>
  )
}

/**
 * Client-side role gate. Cosmetic only — the real enforcement has to live in
 * the database, since anything here can be bypassed from devtools. That matters
 * most for /team, where the role dropdown decides who can reach it.
 */
function RequireRole({ allow, children }: { allow: Role[]; children: React.ReactNode }) {
  const { role } = useSession()
  if (!role) return null
  if (!allow.includes(role)) return <Navigate to={HOME_BY_ROLE[role]} replace />
  return <>{children}</>
}

const ADMIN_ONLY: { path: string; element: React.ReactNode }[] = [
  { path: '/home', element: <AdminHome /> },
  { path: '/rankings', element: <ApplicationRankings /> },
  { path: '/deliberation', element: <Deliberation /> },
  { path: '/scoreboard', element: <Scoreboard /> },
  { path: '/application', element: <ApplicationDesigner /> },
  { path: '/templates', element: <EmailTemplates /> },
  { path: '/check-in', element: <CheckIn /> },
  { path: '/cycles', element: <Cycles /> },
  { path: '/team', element: <Team /> },
]

/** The privacy policy is for everyone, so it doesn't wait to learn who is signed in. */
export default function App() {
  return (
    <Routes>
      <Route
        path="/privacy"
        element={
          <Suspense fallback={<PageLoading />}>
            <Privacy />
          </Suspense>
        }
      />
      <Route path="*" element={<Portal />} />
    </Routes>
  )
}

function Portal() {
  const { role, loading, unreachable } = useSession()

  // Wait for the session check before deciding anything, or a signed-in user
  // sees the login screen flash on every refresh.
  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner label="Loading" />
      </div>
    )
  }

  if (unreachable) {
    // Retry reloads the page: Supabase answers a second try from the failure it
    // remembers for a minute, and only a fresh page forgets it.
    return (
      <div className="flex min-h-screen items-center justify-center">
        <LoadError title="Can't reach the server" onRetry={() => window.location.reload()} />
      </div>
    )
  }

  // Unauthenticated: besides /privacy, the login screen is all there is. Real
  // enforcement is in the database — this only decides what gets drawn.
  if (!role) {
    return (
      <Suspense fallback={<PageLoading />}>
        <Routes>
          <Route path="*" element={<Login />} />
        </Routes>
      </Suspense>
    )
  }

  return (
    <Suspense fallback={<PageLoading />}>
      <Routes>
        <Route element={<AppLayout />}>
          <Route index element={<Navigate to={HOME_BY_ROLE[role]} replace />} />

          {ADMIN_ONLY.map((route) => (
            <Route
              key={route.path}
              path={route.path}
              element={<RequireRole allow={['admin']}>{route.element}</RequireRole>}
            />
          ))}

          <Route
            path="/member"
            element={
              <RequireRole allow={['member']}>
                <MemberHome />
              </RequireRole>
            }
          />
          <Route
            path="/applicants"
            element={
              <RequireRole allow={['admin', 'member']}>
                <Applicants />
              </RequireRole>
            }
          />
          <Route
            path="/groups"
            element={
              <RequireRole allow={['admin', 'member']}>
                <Groups />
              </RequireRole>
            }
          />
          <Route
            path="/sessions"
            element={
              <RequireRole allow={['admin']}>
                <Sessions />
              </RequireRole>
            }
          />
          {/* Admins set interviews up; members pick them up. */}
          <Route
            path="/interviews"
            element={
              <RequireRole allow={['admin', 'member']}>
                {role === 'admin' ? <Interviews /> : <InterviewPickup />}
              </RequireRole>
            }
          />
          {/* The two review surfaces, and which one is live depends on the
              round: head-to-head comparison during the application round,
              scored grading in every round after it. Both are shared with
              members, as are /applicants, /groups, /settings and /help — the
              staff half of the app is mostly common ground, and only the
              cycle-level screens above are admin-only. */}
          <Route
            path="/compare"
            element={
              <RequireRole allow={['admin', 'member']}>
                <ApplicationCompare />
              </RequireRole>
            }
          />
          <Route
            path="/grade"
            element={
              <RequireRole allow={['admin', 'member']}>
                <GradingScreen />
              </RequireRole>
            }
          />
          <Route
            path="/progress"
            element={
              <RequireRole allow={['applicant']}>
                <ApplicantProgress />
              </RequireRole>
            }
          />
          <Route
            path="/apply"
            element={
              <RequireRole allow={['applicant']}>
                <ApplicationForm />
              </RequireRole>
            }
          />
          {/* Staff only: applicants' names come from their application, so there
              is nothing for them to edit here. */}
          <Route
            path="/settings"
            element={
              <RequireRole allow={['admin', 'member']}>
                <Settings />
              </RequireRole>
            }
          />

          <Route
            path="/help"
            element={
              <RequireRole allow={['admin', 'member']}>
                <Help />
              </RequireRole>
            }
          />

          <Route path="*" element={<Navigate to={HOME_BY_ROLE[role]} replace />} />
        </Route>
      </Routes>
    </Suspense>
  )
}
