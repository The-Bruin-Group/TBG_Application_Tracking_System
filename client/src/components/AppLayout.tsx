import { useEffect, useState, type ComponentType } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import type { Cycle, Role, Stage } from '../types'
import { ROLE_LABELS, roundLabel } from '../types'
import { ErrorBoundary } from './ErrorBoundary'
import { Avatar, Drawer, LoadError, Spinner } from './ui'
import { FloatingMenuButton, useHideOnScroll } from './FloatingMenuButton'
import { pageTitle } from '../lib/pageTitles'
import { hasUnsentApplication } from '../lib/applicationForm'
import { getSignedAvatarUrl } from '../lib/avatars'
import { MOBILE_QUERY, useMediaQuery } from '../lib/useMediaQuery'
import {
  BoardIcon,
  CalendarIcon,
  ClipboardIcon,
  ClockIcon,
  CompareIcon,
  DeliberationIcon,
  DocIcon,
  GradeIcon,
  GroupIcon,
  HomeIcon,
  InterviewIcon,
  MailIcon,
  PersonIcon,
  RankingsIcon,
  UsersIcon,
  GearIcon,
  HelpIcon,
} from './icons'

/** Fixed, or worded for the cycle's round. */
type ByRound = string | ((stage?: Stage | null) => string)

export type NavItem = {
  to: string
  label: ByRound
  icon: ComponentType<{ className?: string }>
  /** Optional array of stages where this route should be visible */
  stages?: Stage[]
}
export type NavGroup = { heading: ByRound; items: NavItem[] }

/** The resume round compares applications; the rounds after it go by name. */
const roundHeading = (stage?: Stage | null) => (!stage || stage === 'application' ? 'Reviewing' : roundLabel(stage))

const COMPARE: NavItem = { to: '/compare', label: 'Compare Applications', icon: CompareIcon, stages: ['application'] }
const GROUPS: NavItem = { to: '/groups', label: 'Groups', icon: GroupIcon, stages: ['coffee_chat', 'group_showcase'] }
const INTERVIEWS: NavItem = { to: '/interviews', label: 'Interviews', icon: InterviewIcon, stages: ['group_showcase'] }
const GRADING: NavItem = { to: '/grade', label: 'Grading', icon: GradeIcon, stages: ['coffee_chat', 'group_showcase'] }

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
      // What the round needs, in the order it happens.
      heading: roundHeading,
      items: [
        COMPARE,
        { to: '/sessions', label: 'Sessions', icon: CalendarIcon, stages: ['coffee_chat', 'group_showcase'] },
        GROUPS,
        {
          to: '/check-in',
          label: 'Check-In',
          icon: ClipboardIcon,
          stages: ['coffee_chat', 'group_showcase'],
        },
        INTERVIEWS,
        GRADING,
      ],
    },
    {
      heading: 'Results',
      items: [
        {
          to: '/rankings',
          label: (stage?: Stage | null) =>
            !stage || stage === 'application' ? 'Pairwise Generator' : 'Rankings',
          icon: RankingsIcon,
        },
        { to: '/deliberation', label: 'Deliberation', icon: DeliberationIcon },
        { to: '/templates', label: 'Emails', icon: MailIcon },
        {
          to: '/scoreboard',
          label: 'Grader Progress',
          icon: BoardIcon,
          // Only the resume round hands out work it can count (pairwise
          // assignments). Past it, grading is claimed a group at a time and the
          // assignment table no longer describes who owes what.
          stages: ['application'],
        },
      ],
    },
    {
      heading: 'Setup',
      items: [
        { to: '/team', label: 'Team & Access', icon: PersonIcon },
        { to: '/cycles', label: 'Cycles', icon: ClockIcon },
        { to: '/application', label: 'Application Form', icon: DocIcon, stages: ['application'] },
      ],
    },
  ],
  member: [
    {
      heading: 'Overview',
      items: [
        { to: '/member', label: 'Home', icon: HomeIcon },
        { to: '/applicants', label: 'Applicants', icon: UsersIcon },
      ],
    },
    { heading: roundHeading, items: [COMPARE, GROUPS, INTERVIEWS, GRADING] },
  ],
  applicant: [
    {
      heading: 'Menu',
      items: [
        { to: '/progress', label: 'Application Status', icon: ClockIcon },
        { to: '/apply', label: 'Application Form', icon: DocIcon, stages: ['application'] },
      ],
    },
  ],
}

/** Add a `stages` array to an item to show it only in those rounds. */
export function getNavGroups(role: Role, currentStage?: Stage | null) {
  const worded = (text: ByRound) => (typeof text === 'function' ? text(currentStage) : text)
  return NAV_BY_ROLE[role]
    .map((group) => ({
      heading: worded(group.heading),
      items: group.items
        .filter((item) => {
          // If stages aren't specified, display by default
          if (!item.stages || !currentStage) return true
          return item.stages.includes(currentStage)
        })
        .map((item) => ({
          ...item,
          label: worded(item.label),
        })),
    }))
    // Hide navigation sections if all items inside are filtered out
    .filter((group) => group.items.length > 0)
}

/**
 * Who you are and how to leave. This replaced the dev-only "View as" switcher —
 * role now comes from the signed-in account, and switching it is an admin action
 * on the team screen rather than a dropdown anyone can reach.
 */
function AccountBlock() {
  const { user, role, signOut } = useSession()
  const navigate = useNavigate()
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
          <p className="truncate text-[11px] uppercase tracking-wide text-slate-500">
            {ROLE_LABELS[role]}
          </p>
        </div>
      </div>
      <button
        onClick={async () => {
          if (
            hasUnsentApplication(user.id) &&
            !window.confirm(
              'You have application answers you haven’t submitted. They are saved only in this browser, and signing out erases them. Sign out anyway?',
            )
          ) {
            return
          }
          await signOut()
          // Whoever signs in next starts at their own home page, not on this one.
          navigate('/')
        }}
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
            <div className="px-2.5 pb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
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
  const { cycle, cycles, loading: cyclesLoading, error: cyclesError, refetch: reloadCycles } = useCycle()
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

  // Phones: the floating menu button slides away while the page scrolls down.
  const menuButton = useHideOnScroll(isMobile, location.pathname)

  // Several tabs open on a round day should be tellable apart.
  const title = pageTitle(location.pathname, cycle?.current_stage)
  useEffect(() => {
    const before = document.title
    if (title) document.title = `${title} | Bruin Group ATS`
    return () => {
      document.title = before
    }
  }, [title])

  if (!role) return null

  // Data-heavy pages that need to stretch to the edges of wide monitors
  const isWidePage = [
    '/applicants',
    '/rankings',
    '/deliberation',
    '/scoreboard',
    '/check-in',
    '/groups',
    '/templates',
  ].some((path) => location.pathname.startsWith(path))

  const containerClass = isWidePage ? '' : 'mx-auto w-full max-w-7xl'

  return (
    <div className="flex h-screen bg-bruin-50">
      <Sidebar cycle={cycle} />

      <div className="flex min-w-0 flex-1 flex-col bg-bruin-50 relative">
        {isMobile && (
          <FloatingMenuButton
            hidden={menuButton.hidden}
            expanded={menuOpen}
            onClick={openMenu}
            onReveal={menuButton.reveal}
          />
        )}

        {/* On phones the top padding is the strip the menu button floats in
            (0.75rem inset + 2.75rem button + a little air). The bottom padding
            carries the iPhone home indicator's inset, which the deleted bottom
            bar claimed with a `pb-safe` class that was never defined anywhere
            and compiled to nothing. */}
        <main
          onScroll={menuButton.onScroll}
          className="force-scrollbar min-h-0 flex-1 overflow-auto bg-bruin-50 px-4 pt-[calc(4rem+env(safe-area-inset-top))] pb-[calc(1.5rem+env(safe-area-inset-bottom))] md:px-6 md:pt-6 md:pb-6"
        >
          <div className={containerClass}>
            {/* Every page is about a cycle, and says "no cycle" when there is
                none, so none of them runs until that is actually known. */}
            {cyclesLoading ? (
              <Spinner label="Loading" />
            ) : cyclesError && cycles.length === 0 ? (
              <LoadError title="Couldn't load the recruitment cycle" onRetry={reloadCycles} />
            ) : (
              // Inside the layout, so a page that breaks leaves the sidebar working,
              // and keyed by page, so moving to another one clears the error.
              <ErrorBoundary key={location.pathname}>
                <Outlet />
              </ErrorBoundary>
            )}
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
