import { Navigate, Route, Routes } from 'react-router-dom'
import AppLayout from './components/AppLayout'
import { useSession } from './context/SessionContext'
import type { Role } from './types'
import ApplicantStatus from './pages/ApplicantStatus'
import Demographics from './pages/Demographics'
import GradingProgress from './pages/GradingProgress'
import GradingScreen from './pages/GradingScreen'
import RoundOverview from './pages/RoundOverview'

/** Landing route for each role — also where we bounce anyone who wanders. */
const HOME_BY_ROLE: Record<Role, string> = {
  admin: '/round',
  member: '/grade',
  applicant: '/status',
}

/**
 * Client-side role gate. Cosmetic only — the real enforcement has to live in
 * FastAPI, since anything here can be bypassed from devtools. That matters most
 * for /demographics, which is the one screen holding sensitive data.
 */
function RequireRole({ allow, children }: { allow: Role[]; children: React.ReactNode }) {
  const { role } = useSession()
  if (!allow.includes(role)) return <Navigate to={HOME_BY_ROLE[role]} replace />
  return <>{children}</>
}

export default function App() {
  const { role } = useSession()

  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route index element={<Navigate to={HOME_BY_ROLE[role]} replace />} />

        <Route
          path="/round"
          element={
            <RequireRole allow={['admin']}>
              <RoundOverview />
            </RequireRole>
          }
        />
        {/* Grading is the one screen both admins and members use. */}
        <Route
          path="/grade"
          element={
            <RequireRole allow={['admin', 'member']}>
              <GradingScreen />
            </RequireRole>
          }
        />
        <Route
          path="/demographics"
          element={
            <RequireRole allow={['admin']}>
              <Demographics />
            </RequireRole>
          }
        />
        <Route
          path="/progress"
          element={
            <RequireRole allow={['admin']}>
              <GradingProgress />
            </RequireRole>
          }
        />
        <Route
          path="/status"
          element={
            <RequireRole allow={['applicant']}>
              <ApplicantStatus />
            </RequireRole>
          }
        />

        <Route path="*" element={<Navigate to={HOME_BY_ROLE[role]} replace />} />
      </Route>
    </Routes>
  )
}
