import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getNavGroups } from '../components/AppLayout'
import type { Stage } from '../types'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

describe('Sign In Page & Auth Redesign Tests', () => {
  const loginFilePath = path.resolve(__dirname, '../pages/Login.tsx')
  const sessionContextFilePath = path.resolve(__dirname, '../context/SessionContext.tsx')
  const loginSource = fs.readFileSync(loginFilePath, 'utf-8')
  const sessionSource = fs.readFileSync(sessionContextFilePath, 'utf-8')

  describe('Suite 1: TBG Logo & Card Layout Requirements', () => {
    it('places the TBG logo inside the centered card at the top in a dark blue box', () => {
      assert.ok(
        loginSource.includes('<img src="/tbg-bear.png"'),
        'Must contain TBG bear logo image',
      )
      assert.ok(
        loginSource.includes('items-center') && loginSource.includes('text-center'),
        'Logo container must be centered',
      )
      assert.ok(
        loginSource.includes('bg-bruin-800'),
        'Logo container must render on dark blue background (bg-bruin-800) in a box per style guide',
      )
    })

    it('renders the surrounding page background in light blue per style guide', () => {
      assert.ok(
        loginSource.includes('bg-bruin-50'),
        'Surrounding page background must be light blue (bg-bruin-50) per style guide',
      )
    })

    it('renders "Sign In" heading in black using the display font', () => {
      assert.ok(
        loginSource.includes('font-display'),
        'Heading must use font-display (Bricolage Grotesque) per Design System §4',
      )
      assert.ok(
        loginSource.includes('text-black'),
        'Heading text must be styled with black text color',
      )
      assert.ok(
        loginSource.includes("'Sign In'"),
        'Must render "Sign In" in signin mode',
      )
    })
  })

  describe('Suite 2: Feature Navigation & Form Modes', () => {
    it('includes a dedicated "Forgot password?" option', () => {
      assert.ok(
        loginSource.includes('Forgot password?'),
        'Must contain "Forgot password?" button/link',
      )
      assert.ok(
        loginSource.includes("setMode('forgot')"),
        'Must toggle mode to forgot password on click',
      )
    })

    it('includes a "New User?" option to create an account', () => {
      assert.ok(
        loginSource.includes('New user?'),
        'Must contain "New user?" text label',
      )
      assert.ok(
        loginSource.includes('Create an account'),
        'Must contain action to create an account',
      )
      assert.ok(
        loginSource.includes("setMode('signup')"),
        'Must toggle mode to signup on click',
      )
    })

    it('supports password reset and recovery workflows', () => {
      assert.ok(
        loginSource.includes('resetPassword'),
        'Must integrate resetPassword in Login component',
      )
      assert.ok(
        loginSource.includes('updatePassword'),
        'Must integrate updatePassword for recovery session',
      )
      assert.ok(
        loginSource.includes('isPasswordRecovery'),
        'Must handle isPasswordRecovery state',
      )
    })
  })

  describe('Suite 3: Design System Adherence', () => {
    it('uses design system token classes for form fields, alerts, and buttons', () => {
      assert.ok(
        loginSource.includes('border-slate-300'),
        'Inputs must use border-slate-300 (--border-strong)',
      )
      assert.ok(
        loginSource.includes('focus:border-bruin-500'),
        'Inputs must focus on UCLA Blue',
      )
      assert.ok(
        loginSource.includes('bg-danger-bg') && loginSource.includes('text-danger-fg'),
        'Error alert must use semantic danger token pair',
      )
      assert.ok(
        loginSource.includes('bg-info-bg') && loginSource.includes('text-info-fg'),
        'Notice alert must use semantic info token pair',
      )
    })
  })

  describe('Suite 4: Session Context Methods & Safety', () => {
    it('exposes resetPassword and updatePassword in SessionValue interface', () => {
      assert.ok(
        sessionSource.includes('resetPassword: (email: string) => Promise<{ error: string | null }>'),
        'SessionValue must define resetPassword signature',
      )
      assert.ok(
        sessionSource.includes('updatePassword: (password: string) => Promise<{ error: string | null }>'),
        'SessionValue must define updatePassword signature',
      )
      assert.ok(
        sessionSource.includes('isPasswordRecovery: boolean'),
        'SessionValue must expose isPasswordRecovery flag',
      )
    })
  })

  describe('Suite 5: Admin Dashboard Redesign Structure & Analytics', () => {
    const adminHomeFilePath = path.resolve(__dirname, '../pages/AdminHome.tsx')
    const adminHomeSource = fs.readFileSync(adminHomeFilePath, 'utf-8')

    it('renders the priority hero blocker card with round progress and review action', () => {
      assert.ok(
        adminHomeSource.includes('Round Progress'),
        'Must contain Round Progress metric label',
      )
      assert.ok(
        adminHomeSource.includes('Review now'),
        'Must contain "Review now" primary action button',
      )
    })

    it('renders the Needs Attention section with grouped blockers', () => {
      assert.ok(
        adminHomeSource.includes('Needs Attention'),
        'Must contain Needs Attention section heading',
      )
      assert.ok(
        adminHomeSource.includes('View all'),
        'Must contain quick link to view all attention items',
      )
    })

    it('renders the Pipeline card with review progress and decision outcomes', () => {
      assert.ok(
        adminHomeSource.includes('Pipeline'),
        'Must contain Pipeline section',
      )
      assert.ok(
        adminHomeSource.includes('Decision Outcomes'),
        'Must contain Decision Outcomes breakdown',
      )
      assert.ok(
        adminHomeSource.includes('Advanced') && adminHomeSource.includes('Hold') && adminHomeSource.includes('Rejected'),
        'Must list decision outcome categories',
      )
    })

    it('renders the Team Health card with active grader counts and velocity', () => {
      assert.ok(
        adminHomeSource.includes('Team Health'),
        'Must contain Team Health section',
      )
      assert.ok(
        adminHomeSource.includes('Grader Progress & Velocity'),
        'Must contain Grader Progress & Velocity breakdown',
      )
      assert.ok(
        adminHomeSource.includes('Open full graders dashboard') || adminHomeSource.includes('Open full reviewer scoreboard'),
        'Must contain link to full graders dashboard',
      )
    })

    it('renders the All Attention Items modal and caps preview to 3 items', () => {
      assert.ok(
        adminHomeSource.includes('slice(0, 3)'),
        'Must preview only up to 3 attention items on the dashboard',
      )
      assert.ok(
        adminHomeSource.includes('All attention items'),
        'Must contain All attention items modal title',
      )
      assert.ok(
        adminHomeSource.includes('setShowAttentionModal'),
        'Must have modal state toggle handlers',
      )
    })

    it('styles hero card, progress, and review action in UCLA dark blue', () => {
      assert.ok(
        adminHomeSource.includes('text-bruin-800'),
        'Must use UCLA dark blue text token text-bruin-800',
      )
      assert.ok(
        adminHomeSource.includes('bg-bruin-800'),
        'Must use UCLA dark blue background token bg-bruin-800',
      )
    })

    it('styles the selected stage breakdown card with dark blue and white text', () => {
      assert.ok(
        adminHomeSource.includes('border-bruin-800 bg-bruin-800 text-white'),
        'Selected stage breakdown box must use dark blue (bg-bruin-800) and white text',
      )
    })
  })

  describe('Suite 4: Role-Based Navigation & Screen Access', () => {
    const appPath = path.resolve(__dirname, '../App.tsx')
    const appSource = fs.readFileSync(appPath, 'utf8')

    it('lists Applicants for both Admin and Member', () => {
      const adminNav = getNavGroups('admin')
      const memberNav = getNavGroups('member')
      const hasApplicants = (groups: typeof adminNav) =>
        groups.some((g) => g.items.some((i) => i.to === '/applicants' && i.label === 'Applicants'))
      assert.ok(hasApplicants(adminNav), 'Applicants must be listed in admin sidebar')
      assert.ok(hasApplicants(memberNav), 'Applicants must be listed in member sidebar')
    })

    it('places Grader Progress under Results pointing to /scoreboard', () => {
      const adminNav = getNavGroups('admin', 'application')
      const resultsGroup = adminNav.find((g) => g.heading === 'Results')
      assert.ok(resultsGroup, 'Results group must exist in admin navigation')
      const scoreboardItem = resultsGroup.items.find((i) => i.to === '/scoreboard')
      assert.ok(scoreboardItem, 'Grader Progress pointing to /scoreboard must exist under Results')
      assert.equal(scoreboardItem.label, 'Grader Progress')
    })

    it('places the dynamic Pairwise Generator / Applicant Rankings (/rankings) under Results in sidebar', () => {
      const adminNav = getNavGroups('admin', 'application')
      const resultsGroup = adminNav.find((g) => g.heading === 'Results')
      assert.ok(resultsGroup, 'Results group must exist in admin navigation')
      const rankingsItem = resultsGroup.items.find((i) => i.to === '/rankings')
      assert.ok(rankingsItem, 'Must contain /rankings item under Results')
      assert.equal(rankingsItem.label, 'Pairwise Generator')
    })

    it('dynamically names /rankings Pairwise Generator during application review and Applicant Rankings in later stages', () => {
      // 1. Functional test for application review stage
      const appNav = getNavGroups('admin', 'application')
      const appItem = appNav.find((g) => g.heading === 'Results')?.items.find((i) => i.to === '/rankings')
      assert.equal(appItem?.label, 'Pairwise Generator', 'Should evaluate to "Pairwise Generator" during application stage')

      // 2. Functional test for default stage (null / undefined)
      const defaultNav = getNavGroups('admin', null)
      const defaultItem = defaultNav.find((g) => g.heading === 'Results')?.items.find((i) => i.to === '/rankings')
      assert.equal(defaultItem?.label, 'Pairwise Generator', 'Should evaluate to "Pairwise Generator" when stage is unset/null')

      // 3. Functional test across subsequent evaluation stages
      const laterStages: Stage[] = ['coffee_chat', 'group_showcase', 'final_round', 'decision']
      for (const stage of laterStages) {
        const stageNav = getNavGroups('admin', stage)
        const stageItem = stageNav.find((g) => g.heading === 'Results')?.items.find((i) => i.to === '/rankings')
        assert.equal(stageItem?.label, 'Applicant Rankings', `Should evaluate to "Applicant Rankings" during ${stage} stage`)
      }

      // 4. Verify ApplicationRankings header title logic dynamically reflects stage
      const rankingsPagePath = path.resolve(__dirname, '../pages/ApplicationRankings.tsx')
      const rankingsPageSource = fs.readFileSync(rankingsPagePath, 'utf8')
      assert.ok(
        rankingsPageSource.includes("isApplicationReview ? 'Pairwise Generator' : 'Applicant Rankings'"),
        'ApplicationRankings must dynamically set header title based on isApplicationReview',
      )
    })

    it('places Groups under Admin section for coffee_chat and group_showcase', () => {
      const appNav = getNavGroups('admin', 'application')
      const chatNav = getNavGroups('admin', 'coffee_chat')
      const showcaseNav = getNavGroups('admin', 'group_showcase')

      const hasGroups = (groups: typeof appNav) =>
        groups.some((g) => g.items.some((i) => i.to === '/groups'))
      assert.equal(hasGroups(appNav), false, 'Groups must not appear during application stage')
      assert.equal(hasGroups(chatNav), true, 'Groups must appear during coffee_chat stage')
      assert.equal(hasGroups(showcaseNav), true, 'Groups must appear during group_showcase stage')
    })

    it('allows both Admin and Member roles to access /applicants in App.tsx', () => {
      assert.ok(
        appSource.includes("path=\"/applicants\"") &&
        appSource.includes("allow={['admin', 'member']}"),
        'Must allow admin and member to access /applicants route',
      )
    })
  })

  describe('Suite 5: Cycle Conclusion and Close Button', () => {
    const cyclesPath = path.resolve(__dirname, '../pages/Cycles.tsx')
    const cyclesSource = fs.readFileSync(cyclesPath, 'utf8')
    const cycleContextPath = path.resolve(__dirname, '../context/CycleContext.tsx')
    const cycleContextSource = fs.readFileSync(cycleContextPath, 'utf8')

    it('provides closeCycle in CycleContext interface and provider', () => {
      assert.ok(
        cycleContextSource.includes('closeCycle: (id: string) => Promise<{ error: string | null }>'),
        'CycleContext must declare closeCycle in interface',
      )
      assert.ok(
        cycleContextSource.includes("supabase.rpc('close_cycle'"),
        'CycleContext provider must implement closeCycle RPC invocation',
      )
    })

    it('renders Close Cycle button with confirmation on Cycles page when decision reached', () => {
      assert.ok(
        cyclesSource.includes('Close Cycle') &&
        cyclesSource.includes('Confirm Close Cycle') &&
        cyclesSource.includes('closeCycle(cycle.id)'),
        'Cycles page must render Close Cycle button when cycle is in decision stage and live',
      )
    })
  })
})
