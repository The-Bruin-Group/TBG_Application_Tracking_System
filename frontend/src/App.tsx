import { Navigate, Route, Routes } from 'react-router-dom'
import AppLayout from './components/AppLayout'
import { useSession } from './context/SessionContext'
import type { Role } from './types'
import AdminHome from './pages/AdminHome'
import Applicants from './pages/Applicants'
import ApplicantProgress from './pages/ApplicantProgress'
import ApplicationCompare from './pages/ApplicationCompare'
import ApplicationForm from './pages/ApplicationForm'
import ApplicationRankings from './pages/ApplicationRankings'
import Cycles from './pages/Cycles'
import Demographics from './pages/Demographics'
import GradingScreen from './pages/GradingScreen'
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
 * FastAPI, since anything here can be bypassed from devtools. That matters most
 * for /demographics, which is the one screen holding sensitive data, and for
 * /team, where the role dropdown decides who can reach it.
 */
function RequireRole({ allow, children }: { allow: Role[]; children: React.ReactNode }) {
  const { role } = useSession()
  if (!allow.includes(role)) return <Navigate to={HOME_BY_ROLE[role]} replace />
  return <>{children}</>
}

const ADMIN_ONLY: { path: string; element: React.ReactNode }[] = [
  { path: '/home', element: <AdminHome /> },
  { path: '/rankings', element: <ApplicationRankings /> },
  { path: '/scoreboard', element: <Scoreboard /> },
  { path: '/demographics', element: <Demographics /> },
  { path: '/applicants', element: <Applicants /> },
  { path: '/cycles', element: <Cycles /> },
  { path: '/team', element: <Team /> },
]

export default function App() {
  const { role } = useSession()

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
