import { NavLink, Outlet } from 'react-router-dom'
import { useSession } from '../context/SessionContext'
import type { Role } from '../types'
import { Avatar } from './ui'

const NAV_BY_ROLE: Record<Role, { to: string; label: string }[]> = {
  admin: [
    { to: '/round', label: 'Current round' },
    { to: '/grade', label: 'Grading' },
    { to: '/demographics', label: 'Demographics' },
    { to: '/progress', label: 'Reviewer progress' },
  ],
  member: [{ to: '/grade', label: 'Grading' }],
  applicant: [{ to: '/status', label: 'My application' }],
}

const ROLES: { value: Role; label: string }[] = [
  { value: 'admin', label: 'Admin' },
  { value: 'member', label: 'Club member' },
  { value: 'applicant', label: 'Applicant' },
]

function RoleSwitcher() {
  const { role, switchRole } = useSession()

  return (
    <label className="flex items-center gap-2 rounded-lg bg-bruin-900/40 px-2.5 py-1.5 ring-1 ring-inset ring-white/15">
      <span className="text-[11px] font-medium uppercase tracking-wide text-bruin-200">
        View as
      </span>
      <select
        value={role}
        onChange={(e) => switchRole(e.target.value as Role)}
        className="bg-transparent text-sm font-medium text-white outline-none"
      >
        {ROLES.map((r) => (
          <option key={r.value} value={r.value} className="text-slate-900">
            {r.label}
          </option>
        ))}
      </select>
    </label>
  )
}

export default function AppLayout() {
  const { user, role } = useSession()

  return (
    <div className="flex min-h-full flex-col">
      <header className="bg-bruin-800 text-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-6 px-6 py-3">
          <div className="flex items-center gap-8">
            <div className="flex items-center gap-2.5">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gold-500 text-sm font-bold text-bruin-900">
                TBG
              </span>
              <span className="text-sm font-semibold tracking-tight">
                The Bruin Group
                <span className="ml-2 font-normal text-bruin-200">Recruiting</span>
              </span>
            </div>

            <nav className="flex items-center gap-1">
              {NAV_BY_ROLE[role].map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end
                  className={({ isActive }) =>
                    `rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                      isActive
                        ? 'bg-white/15 text-white'
                        : 'text-bruin-100 hover:bg-white/10 hover:text-white'
                    }`
                  }
                >
                  {item.label}
                </NavLink>
              ))}
            </nav>
          </div>

          <div className="flex items-center gap-3">
            {/* Dev-only: disappears once real auth determines the role. */}
            <RoleSwitcher />
            <div className="flex items-center gap-2">
              <Avatar name={user.full_name} size="sm" />
              <div className="hidden text-right leading-tight sm:block">
                <div className="text-sm font-medium">{user.full_name}</div>
                <div className="text-xs text-bruin-200">{user.email}</div>
              </div>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 px-6 py-8">
        <Outlet />
      </main>
    </div>
  )
}
