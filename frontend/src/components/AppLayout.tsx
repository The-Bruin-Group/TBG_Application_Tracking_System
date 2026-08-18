import { useState, type ComponentType, type ReactNode } from 'react'
import { NavLink, Outlet } from 'react-router-dom'
import { useSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import type { Cycle, Role, Stage } from '../types'
import { STAGE_LABELS } from '../types'
import { TopBarContext } from './topbar'
import {
  BoardIcon,
  ChartIcon,
  ClockIcon,
  DocIcon,
  HomeIcon,
  PersonIcon,
  UsersIcon,
} from './icons'

type NavItem = { 
  to: string 
  label: string 
  icon: ComponentType<{ className?: string }>
  /** Optional array of stages where this route should be visible */
  stages?: Stage[] 
}
type NavGroup = { heading: string; items: NavItem[] }

/**
 * Base navigation template. 
 * Add a `stages` array to any item to restrict its visibility to specific cycle stages.
 */
const NAV_BY_ROLE: Record<Role, NavGroup[]> = {
  admin: [
    {
      heading: 'Menu',
      items: [
        { to: '/home', label: 'Admin Home', icon: HomeIcon },
        { 
          to: '/compare', 
          label: 'Application Review', 
          icon: BoardIcon, 
          stages: ['application'] 
        },
        { 
          to: '/rankings', 
          label: 'Application Rankings', 
          icon: ChartIcon, 
          stages: ['application', 'decision'] 
        },
        { 
          to: '/grade', 
          label: 'Round Grading', 
          icon: DocIcon, 
          stages: ['coffee_chat', 'group_showcase', 'final_round'] 
        },
        {
          to: '/scoreboard',
          label: 'Scoreboard',
          icon: BoardIcon,
          stages: ['application', 'group_showcase', 'final_round', 'decision']
        },
        { to: '/demographics', label: 'Demographics', icon: ChartIcon },
      ],
    },
    {
      heading: 'Admin',
      items: [
        { to: '/applicants', label: 'Applicants', icon: UsersIcon },
        { to: '/cycles', label: 'Cycles', icon: ClockIcon },
        { to: '/team', label: 'Team', icon: PersonIcon },
      ],
    },
  ],
  member: [
    {
      heading: 'Menu',
      items: [
        { to: '/member', label: 'Home', icon: HomeIcon },
        { 
          to: '/compare', 
          label: 'Application Review', 
          icon: BoardIcon, 
          stages: ['application'] 
        },
        { 
          to: '/grade', 
          label: 'Round Grading', 
          icon: DocIcon, 
          stages: ['coffee_chat', 'group_showcase', 'final_round'] 
        },
      ],
    },
  ],
  // Kept in the data model but with no UI in this build — the app is
  // members/admin-only and application submission is handled elsewhere.
  applicant: [],
}

const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  member: 'Club member',
  applicant: 'Applicant',
}

function RoleSwitcher() {
  const { role, switchRole } = useSession()

  return (
    <label className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-2.5 py-2">
      <span className="text-[11px] font-medium uppercase tracking-wide text-slate-400">
        View as
      </span>
      <select
        value={role}
        onChange={(e) => switchRole(e.target.value as Role)}
        className="bg-transparent text-sm font-medium text-slate-700 outline-none"
      >
        {(Object.keys(ROLE_LABELS) as Role[])
          .filter((r) => r !== 'applicant')
          .map((r) => (
            <option key={r} value={r}>
              {ROLE_LABELS[r]}
            </option>
          ))}
      </select>
    </label>
  )
}

function Sidebar({ cycle }: { cycle: Cycle | null }) {
  const { user, role } = useSession()
  const currentStage = cycle?.current_stage

  // Filter items based on the active stage
  const navGroups = NAV_BY_ROLE[role]
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => {
        // If stages aren't specified, display by default
        if (!item.stages || !currentStage) return true
        return item.stages.includes(currentStage)
      }),
    }))
    // Hide navigation sections if all items inside are filtered out
    .filter((group) => group.items.length > 0)

  return (
    <aside className="flex w-60 shrink-0 flex-col border-r border-slate-200 bg-white">
      <div className="flex items-center gap-2.5 border-b border-slate-200 px-5 py-4">
        <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-bruin-800">
          <img src="/tbg-bear.png" alt="The Bruin Group" className="h-6 w-6 object-contain" />
        </span>
        <span className="text-base font-semibold tracking-tight text-slate-900">
          Bruin Group ATS
        </span>
      </div>

      <nav className="flex-1 space-y-6 overflow-y-auto px-3 py-5">
        {navGroups.map((group) => (
          <div key={group.heading}>
            <div className="px-2.5 pb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              {group.heading}
            </div>
            <ul className="space-y-0.5">
              {group.items.map((item) => (
                <li key={item.to}>
                  <NavLink
                    to={item.to}
                    className={({ isActive }) =>
                      `flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors ${
                        isActive
                          ? 'bg-bruin-700 text-white'
                          : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                      }`
                    }
                  >
                    <item.icon />
                    {item.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>

      <div className="space-y-2 border-t border-slate-200 px-4 py-4">
        <div>
          <div className="truncate text-sm font-semibold text-slate-900">
            {user.full_name}
          </div>
          <div className="text-xs text-slate-500">{ROLE_LABELS[role]}</div>
        </div>
        <RoleSwitcher />
      </div>
    </aside>
  )
}

function CyclePill({ cycle }: { cycle: Cycle | null }) {
  if (!cycle) return null
  return (
    <span className="inline-flex items-center rounded-full bg-bruin-50 px-3 py-1 text-xs font-medium text-bruin-700 ring-1 ring-inset ring-bruin-100">
      {cycle.name} · {STAGE_LABELS[cycle.current_stage]}
    </span>
  )
}

export default function AppLayout() {
  const { role } = useSession()
  const [actions, setActions] = useState<ReactNode>(null)
  const { cycle } = useCycle()

  return (
    <div className="flex h-screen bg-slate-50">
      <Sidebar cycle={cycle} />

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-slate-200 bg-white px-6 py-3">
          <CyclePill cycle={cycle} />
          <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-600">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden />
            {ROLE_LABELS[role]}
          </span>
          <div className="ml-auto flex items-center gap-3">{actions}</div>
        </header>

        <main className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
          <TopBarContext.Provider value={setActions}>
            <Outlet />
          </TopBarContext.Provider>
        </main>
      </div>
    </div>
  )
}