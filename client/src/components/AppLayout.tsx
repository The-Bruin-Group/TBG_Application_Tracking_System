import { useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { useSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import type { Cycle, Role, Stage } from '../types'
import { TopBarContext } from './topbar'
import { Avatar, Drawer } from './ui'
import { getSignedAvatarUrl } from '../lib/avatars'
import { MOBILE_QUERY, useMediaQuery } from '../lib/useMediaQuery'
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
  MenuIcon,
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
          // Only the resume round hands out work it can count (pairwise
          // assignments). Past it, grading is claimed a group at a time and the
          // assignment table no longer describes who owes what.
          stages: ['application'],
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

/**
 * The navigation itself, independent of what is holding it.
 *
 * Rendered twice: inside the fixed sidebar on desktop, and inside the drawer on
 * mobile. It is one component rather than two because the footer is the only
 * route to Settings, Help and signing out — when the mobile shell had its own
 * hand-written nav, those three were simply missing from it, and there was no
 * way to sign out on a phone at all.
 */
function SidebarNav({ cycle }: { cycle: Cycle | null }) {
  const { role } = useSession()
  const currentStage = cycle?.current_stage
  if (!role) return null

  // Filter items based on the active stage and evaluate dynamic labels
  const navGroups = getNavGroups(role, currentStage)

  return (
    <>
      <div className="flex h-16 shrink-0 items-center gap-2.5 border-b border-slate-200 px-5">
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
    </>
  )
}

function Sidebar({ cycle }: { cycle: Cycle | null }) {
  return (
    <aside className="hidden md:flex w-60 shrink-0 flex-col border-r border-slate-200 bg-white">
      <SidebarNav cycle={cycle} />
    </aside>
  )
}

export default function AppLayout() {
  const { role } = useSession()
  const [actions, setActions] = useState<ReactNode>(null)
  const { cycle } = useCycle()
  const location = useLocation()
  const isMobile = useMediaQuery(MOBILE_QUERY)

  /**
   * Tapping a destination should both navigate and get out of the way. Scoping
   * the open state to the path it was opened at closes the drawer on any
   * navigation — including one nothing here initiated, like the role gate
   * bouncing you home — and derives it during render, so it costs no second
   * pass the way an effect that calls setState would.
   */
  const [menu, setMenu] = useState({ open: false, path: location.pathname })
  const menuOpen = menu.open && menu.path === location.pathname
  const openMenu = () => setMenu({ open: true, path: location.pathname })
  const closeMenu = () => setMenu((prev) => ({ ...prev, open: false }))

  if (!role) return null

  // The bar exists for the hamburger and for whatever the current screen pushes
  // into it. On desktop the hamburger is hidden, so a screen that injects
  // nothing leaves the bar with no reason to occupy any height at all.
  const showBar = isMobile || actions !== null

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
        {/*
          What used to be a permanent 64px white bar across every screen. It is
          now transparent, sized by its contents, and rendered only when it has
          any — which on a desktop viewing a screen that injects nothing is
          never, so the grading surfaces get the whole height back.
        */}
        {showBar && (
          <div className="flex shrink-0 items-center gap-3 px-4 pt-4 md:px-6">
            <button
              type="button"
              onClick={openMenu}
              aria-label="Open navigation"
              aria-expanded={menuOpen}
              className="-ml-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 md:hidden"
            >
              <MenuIcon className="h-5 w-5" />
            </button>
            {actions && <div className="ml-auto flex items-center gap-3">{actions}</div>}
          </div>
        )}

        {/* The bottom padding carries the iPhone home indicator's inset, which
            the deleted bottom bar claimed with a `pb-safe` class that was never
            defined anywhere and compiled to nothing. */}
        <main className="force-scrollbar min-h-0 flex-1 overflow-auto bg-bruin-50 px-4 py-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] md:px-6 md:pb-6">
          <div className={containerClass}>
            <TopBarContext.Provider value={setActions}>
              <Outlet />
            </TopBarContext.Provider>
          </div>
        </main>
      </div>

      {menuOpen && (
        <Drawer
          side="left"
          label="Navigation"
          onClose={closeMenu}
          className="max-w-[17rem]"
        >
          <SidebarNav cycle={cycle} />
        </Drawer>
      )}
    </div>
  )
}
