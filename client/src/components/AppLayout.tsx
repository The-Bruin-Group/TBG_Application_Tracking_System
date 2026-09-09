import { useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { useSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import type { Cycle, Role, Stage } from '../types'
import { STAGE_LABELS } from '../types'
import { TopBarContext } from './topbar'
import { Avatar } from './ui'
import { getSignedAvatarUrl } from '../lib/avatars'
import {
  BoardIcon,
  ChartIcon,
  ClipboardIcon,
  ClockIcon,
  CompareIcon,
  DeliberationIcon,
  DocIcon,
  HomeIcon,
  PersonIcon,
  RankingsIcon,
  UsersIcon,
  GearIcon,
  HelpIcon,
} from './icons'

export type NavItem = { 
  to: string 
  label: string | ((stage?: Stage | null) => string)
  icon: ComponentType<{ className?: string }>
  /** Optional array of stages where this route should be visible */
  stages?: Stage[] 
}
export type NavGroup = { heading: string; items: NavItem[] }

export function getNavGroups(role: Role, currentStage?: Stage | null) {
  return NAV_BY_ROLE[role]
    .map((group) => ({
      ...group,
      items: group.items
        .filter((item) => {
          // If stages aren't specified, display by default
          if (!item.stages || !currentStage) return true
          return item.stages.includes(currentStage)
        })
        .map((item) => ({
          ...item,
          label: typeof item.label === 'function' ? item.label(currentStage) : item.label,
        })),
    }))
    // Hide navigation sections if all items inside are filtered out
    .filter((group) => group.items.length > 0)
}

/**
 * Base navigation template. 
 * Add a `stages` array to any item to restrict its visibility to specific cycle stages.
 */
export const NAV_BY_ROLE: Record<Role, NavGroup[]> = {
  admin: [
    {
      heading: 'Overview',
      items: [
        { to: '/home', label: 'Home', icon: HomeIcon },
        { to: '/applicants', label: 'Applicants', icon: UsersIcon },
      ],
    },
    {
      heading: 'Reviewing',
      items: [
        {
          to: '/compare',
          label: 'Compare Applications',
          icon: CompareIcon,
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
    {
      heading: 'Results',
      items: [
        {
          to: '/rankings',
          label: (stage?: Stage | null) =>
            !stage || stage === 'application' ? 'Pairwise Generator' : 'Applicant Rankings',
          icon: RankingsIcon,
        },
        { to: '/deliberation', label: 'Deliberation', icon: DeliberationIcon },
        { to: '/templates', label: 'Email Management', icon: DocIcon },
        {
          to: '/scoreboard',
          label: 'Grader Progress',
          icon: BoardIcon,
          stages: ['application', 'coffee_chat', 'group_showcase', 'final_round', 'decision'],
        },
        { to: '/demographics', label: 'Demographics', icon: ChartIcon },
      ],
    },
    {
      heading: 'Rounds',
      items: [
        {
          to: '/groups',
          label: 'Groups',
          icon: UsersIcon,
          stages: ['coffee_chat', 'group_showcase'],
        },
        {
          to: '/check-in',
          label: 'Check-In',
          icon: ClipboardIcon,
          stages: ['coffee_chat', 'group_showcase'],
        },
      ],
    },
    {
      heading: 'Setup',
      items: [
        { to: '/team', label: 'Team & Access', icon: PersonIcon },
        { to: '/cycles', label: 'Cycles', icon: ClockIcon },
        { to: '/application', label: 'Application Form', icon: DocIcon, stages: ['application'] },
        { to: '/google-form', label: 'Google Form Sync', icon: ClipboardIcon, stages: ['application']},
      ],
    },
  ],
  member: [
    {
      heading: 'Menu',
      items: [
        { to: '/member', label: 'Home', icon: HomeIcon },
        { to: '/applicants', label: 'Applicants', icon: UsersIcon },
        {
          to: '/groups',
          label: 'Groups',
          icon: UsersIcon,
          stages: ['coffee_chat', 'group_showcase'],
        },
        {
          to: '/compare',
          label: 'Compare Applications',
          icon: CompareIcon,
          stages: ['application'],
        },
        {
          to: '/grade',
          label: 'Round Grading',
          icon: DocIcon,
          stages: ['coffee_chat', 'group_showcase', 'final_round'],
        },
      ],
    },
  ],
  applicant: [
    {
      heading: 'Menu',
      items: [
        { to: '/progress', label: 'Application Status', icon: ClockIcon },
      ],
    },
  ],
}

const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  member: 'Club member',
  applicant: 'Applicant',
}

/**
 * Who you are and how to leave. This replaced the dev-only "View as" switcher —
 * role now comes from the signed-in account, and switching it is an admin action
 * on the team screen rather than a dropdown anyone can reach.
 */
function AccountBlock() {
  const { user, role, signOut } = useSession()
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null)

  // The avatars bucket is private, so the stored path needs signing before it
  // can render. Until then (or on failure) Avatar falls back to initials.
  useEffect(() => {
    let active = true
    getSignedAvatarUrl(user?.avatar_path).then((url) => {
      if (active) setAvatarUrl(url)
    })
    return () => {
      active = false
    }
  }, [user?.avatar_path])

  if (!user || !role) return null

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-slate-200 px-2.5 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <Avatar name={user.full_name} size="sm" headshotUrl={avatarUrl} />
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-slate-800">{user.full_name}</p>
          <p className="truncate text-[11px] uppercase tracking-wide text-slate-400">
            {ROLE_LABELS[role]}
          </p>
        </div>
      </div>
      <button
        onClick={signOut}
        className="rounded-md border border-slate-200 px-2 py-1 text-xs font-medium text-slate-600 transition hover:bg-slate-50"
      >
        Sign out
      </button>
    </div>
  )
}

function Sidebar({ cycle }: { cycle: Cycle | null }) {
  const { role } = useSession()
  const currentStage = cycle?.current_stage
  if (!role) return null

  // Filter items based on the active stage and evaluate dynamic labels
  const navGroups = getNavGroups(role, currentStage)

  return (
    <aside className="hidden md:flex w-60 shrink-0 flex-col border-r border-slate-200 bg-white">
      <div className="flex h-16 items-center gap-2.5 border-b border-slate-200 px-5">
        <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-bruin-800">
          <img src="/tbg-bear.png" alt="The Bruin Group" width="24" height="24" className="h-6 w-6 object-contain" />
        </span>
        <span className="font-display text-base font-semibold tracking-tight text-bruin-900">
          Bruin Group ATS
        </span>
      </div>

      <nav className="force-scrollbar flex-1 space-y-6 overflow-y-auto px-3 py-5">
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

      <div className="border-t border-slate-200 px-4 py-4 flex flex-col gap-3">
        {['admin', 'member'].includes(role) && (
          <NavLink
            to="/settings"
            className={({ isActive }) =>
              `flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors ${
                isActive
                  ? 'bg-bruin-700 text-white'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`
            }
          >
            <GearIcon />
            Settings
          </NavLink>
        )}
        {['admin', 'member'].includes(role) && (
          <NavLink
            to="/help"
            className={({ isActive }) =>
              `flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors ${
                isActive
                  ? 'bg-bruin-700 text-white'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`
            }
          >
            <HelpIcon />
            Help
          </NavLink>
        )}
        <AccountBlock />
      </div>
    </aside>
  )
}

/**
 * Which cycle you are looking at. A dropdown for admins once there is more than
 * one; a plain label for everyone else, since only admins can page back through
 * past cycles.
 *
 * Viewing a cycle that is not live is called out, because every number on screen
 * changes underneath you and that is easy to miss.
 */
function CyclePicker({ cycle }: { cycle: Cycle | null }) {
  const { role } = useSession()
  const { cycles, selectCycle } = useCycle()
  if (!cycle) return null

  const label = (c: Cycle) => `${c.name} · ${STAGE_LABELS[c.current_stage]}`
  const canSwitch = role === 'admin' && cycles.length > 1

  return (
    <span className="inline-flex items-center gap-2">
      {canSwitch ? (
        <select
          value={cycle.id}
          onChange={(e) => selectCycle(e.target.value)}
          aria-label="Recruitment cycle"
          className="rounded-full bg-bruin-50 px-3 py-1 text-xs font-medium text-bruin-700 ring-1 ring-inset ring-bruin-100 outline-none focus:ring-2 focus:ring-bruin-400"
        >
          {cycles.map((c) => (
            <option key={c.id} value={c.id}>
              {label(c)}
            </option>
          ))}
        </select>
      ) : (
        <span className="inline-flex items-center rounded-full bg-bruin-50 px-3 py-1 text-xs font-medium text-bruin-700 ring-1 ring-inset ring-bruin-100">
          {label(cycle)}
        </span>
      )}

      {!cycle.is_active && (
        <span className="inline-flex items-center rounded-full bg-warning-bg px-2.5 py-1 text-xs font-medium text-warning-fg">
          Not the live cycle
        </span>
      )}
    </span>
  )
}

export default function AppLayout() {
  const { role } = useSession()
  const [actions, setActions] = useState<ReactNode>(null)
  const { cycle } = useCycle()
  const location = useLocation()

  if (!role) return null

  const navGroups = getNavGroups(role, cycle?.current_stage)

  // Data-heavy pages that need to stretch to the edges of wide monitors
  const isWidePage = [
    '/applicants',
    '/rankings',
    '/deliberation',
    '/scoreboard',
    '/check-in',
    '/demographics',
    '/groups'
  ].some((path) => location.pathname.startsWith(path))

  const containerClass = isWidePage ? '' : 'mx-auto w-full max-w-7xl'

  return (
    <div className="flex h-screen bg-bruin-50">
      <Sidebar cycle={cycle} />

      <div className="flex min-w-0 flex-1 flex-col bg-bruin-50 relative">
        <header className="flex h-16 shrink-0 items-center gap-3 border-b border-slate-200 bg-white px-6">
          <CyclePicker cycle={cycle} />
          <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-600">
            <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden />
            {ROLE_LABELS[role]}
          </span>
          <div className="ml-auto flex items-center gap-3">{actions}</div>
        </header>

        <main className="force-scrollbar min-h-0 flex-1 overflow-auto px-6 py-6 pb-20 md:pb-6 bg-bruin-50">
          <div className={containerClass}>
            <TopBarContext.Provider value={setActions}>
              <Outlet />
            </TopBarContext.Provider>
          </div>
        </main>
        
        <nav className="fixed bottom-0 inset-x-0 flex md:hidden bg-white border-t border-slate-200 z-50 justify-around pb-safe">
          {navGroups.flatMap((g) => g.items).map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                `flex flex-1 flex-col items-center justify-center gap-1 py-2 text-[10px] font-medium transition-colors ${
                  isActive ? 'text-bruin-800' : 'text-slate-500 hover:text-slate-900'
                }`
              }
            >
              <item.icon className="h-5 w-5" />
              <span className="truncate px-1 text-center w-full">{item.label as string}</span>
            </NavLink>
          ))}
        </nav>
      </div>
    </div>
  )
}
