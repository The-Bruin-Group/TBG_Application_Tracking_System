import { Navigate, Route, Routes } from 'react-router-dom'
import AppLayout from './components/AppLayout'
import { useSession } from './context/SessionContext'
import type { Role } from './types'
import AdminHome from './pages/AdminHome'
import Applicants from './pages/Applicants'
import CheckIn from './pages/CheckIn'
import ImportApplicants from './pages/ImportApplicants'
import Login from './pages/Login'
import { Spinner } from './components/ui'
import ApplicantProgress from './pages/ApplicantProgress'
import ApplicationCompare from './pages/ApplicationCompare'
import ApplicationForm from './pages/ApplicationForm'
import ApplicationRankings from './pages/ApplicationRankings'
import Cycles from './pages/Cycles'
import Deliberation from './pages/Deliberation'
import Demographics from './pages/Demographics'
import GradingScreen from './pages/GradingScreen'
import Groups from './pages/Groups'
import MemberHome from './pages/MemberHome'
import Scoreboard from './pages/Scoreboard'
import Team from './pages/Team'

/** Landing route for each role — also where we bounce anyone who wanders. */
const HOME_BY_ROLE: Record<Role, string> = {
  admin: '/home',
  member: '/member',
  applicant: '/progress',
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
  { path: '/demographics', element: <Demographics /> },
  { path: '/import', element: <ImportApplicants /> },
  { path: '/check-in', element: <CheckIn /> },
  { path: '/cycles', element: <Cycles /> },
  { path: '/team', element: <Team /> },
]

export default function App() {
  const { role, loading } = useSession()

  // Wait for the session check before deciding anything, or a signed-in user
  // sees the login screen flash on every refresh.
  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner label="Loading" />
      </div>
    )
  }

  // Unauthenticated: the login screen is the only thing that exists. Real
  // enforcement is in the database — this only decides what gets drawn.
  if (!role) {
    return (
      <Routes>
        <Route path="*" element={<Login />} />
      </Routes>
    )
  }

  return (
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
        {/* Grading is the one screen both admins and members use. */}
        <Route
          path="/compare"
          element={
            <RequireRole allow={['admin', 'member']}>
              <ApplicationCompare />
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

        <Route path="*" element={<Navigate to={HOME_BY_ROLE[role]} replace />} />
      </Route>
    </Routes>
  )
}
