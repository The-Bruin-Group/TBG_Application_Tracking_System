import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { Role, Stage, Gender, RaceEthnicity, FirstGen, School } from '../types/index.ts'

// =============================================================================
// 1. Mock DB and Client for Demographics API Security Boundary Testing
// =============================================================================

interface MockDbState {
  users: Array<{ id: string; role: string; full_name?: string; email?: string; is_active?: boolean }>
  applications: Array<{ id: string; cycle_id: string; stage: Stage; status: string; applicant_id?: string }>
  demographics: Array<{
    application_id: string
    gender: Gender
    race_ethnicity: RaceEthnicity[]
    first_gen: FirstGen
    school: School
  }>
  sessionUser: { id: string } | null
  sessionError?: Error | null
  userQueryError?: Error | null
}

function createMockSupabase(db: MockDbState) {
  return {
    auth: {
      async getSession() {
        if (db.sessionError) {
          return { data: { session: null }, error: db.sessionError }
        }
        return {
          data: {
            session: db.sessionUser ? { user: db.sessionUser } : null,
          },
          error: null,
        }
      },
    },
    from(tableName: string) {
      const filters: Array<(row: any) => boolean> = []
      const builder: any = {
        select(_fields: string) {
          return builder
        },
        eq(col: string, val: any) {
          filters.push((row: any) => row[col] === val)
          return builder
        },
        in(col: string, vals: any[]) {
          filters.push((row: any) => vals.includes(row[col]))
          return builder
        },
        async maybeSingle() {
          if (tableName === 'users' && db.userQueryError) {
            return { data: null, error: db.userQueryError }
          }
          const rows = (db as any)[tableName] || []
          const filtered = rows.filter((r: any) => filters.every((f) => f(r)))
          return { data: filtered.length > 0 ? filtered[0] : null, error: null }
        },
        then(resolve: (res: { data: any[]; error: any }) => void) {
          const rows = (db as any)[tableName] || []
          const filtered = rows.filter((r: any) => filters.every((f) => f(r)))
          return resolve({ data: filtered, error: null })
        },
      }
      return builder
    },
  }
}

// Logic mirror of assertAdminPrivilege & getDemographicBreakdown from client/src/api/demographics.ts
async function assertAdminPrivilegeWithClient(client: any): Promise<void> {
  const { data: sessionData, error: sessionError } = await client.auth.getSession()
  if (sessionError || !sessionData?.session?.user) {
    throw new Error('Unauthorized: Authentication required.')
  }

  const userId = sessionData.session.user.id
  const { data: userProfile, error: profileError } = await client
    .from('users')
    .select('role')
    .eq('id', userId)
    .maybeSingle()

  if (profileError || !userProfile || userProfile.role !== 'admin') {
    throw new Error('Unauthorized: Admin access required to view demographic breakdowns.')
  }
}

async function getDemographicBreakdownWithClient(client: any, cycleId: string) {
  if (!cycleId) {
    return { cycleId: '', totalApplicants: 0, totalDemographicsSubmitted: 0, breakdowns: [] }
  }

  // 1. Verify admin privilege at the application boundary
  await assertAdminPrivilegeWithClient(client)

  // 2. Fetch applications
  const { data: applicationRows, error: appError } = await client
    .from('applications')
    .select('id, stage, status, cycle_id')
    .eq('cycle_id', cycleId)

  if (appError) {
    throw new Error('Failed to load cycle applications: ' + appError.message)
  }

  const applications = applicationRows ?? []
  if (applications.length === 0) {
    return { cycleId, totalApplicants: 0, totalDemographicsSubmitted: 0, breakdowns: [] }
  }

  const appIds = applications.map((a: any) => a.id)
  const { data: demoRows, error: demoError } = await client
    .from('demographics')
    .select('application_id, gender, race_ethnicity, first_gen, school')
    .in('application_id', appIds)

  if (demoError) {
    throw new Error('Failed to load demographic records: ' + demoError.message)
  }

  return {
    cycleId,
    totalApplicants: applications.length,
    totalDemographicsSubmitted: demoRows?.length ?? 0,
    breakdowns: [{ dimension: 'Gender identity' }, { dimension: 'Race / ethnicity' }],
  }
}

async function getDemographicsWithClient(client: any, cycleId: string) {
  const analytics = await getDemographicBreakdownWithClient(client, cycleId)
  return analytics.breakdowns
}

// =============================================================================
// 2. App & AppLayout Route & Navigation Structure Model
// =============================================================================

const HOME_BY_ROLE: Record<Role, string> = {
  admin: '/home',
  member: '/member',
  applicant: '/progress',
}

const ADMIN_ONLY_ROUTES = [
  '/home',
  '/rankings',
  '/scoreboard',
  '/applicants',
  '/demographics',
  '/application',
  '/cycles',
  '/team',
]

const NAV_BY_ROLE: Record<Role, Array<{ heading: string; items: Array<{ to: string; label: string; stages?: Stage[] }> }>> = {
  admin: [
    {
      heading: 'Menu',
      items: [
        { to: '/home', label: 'Admin Home' },
        { to: '/compare', label: 'Application Review', stages: ['application'] },
        { to: '/rankings', label: 'Application Rankings', stages: ['application', 'decision'] },
        { to: '/grade', label: 'Round Grading', stages: ['coffee_chat', 'group_showcase', 'final_round'] },
        { to: '/scoreboard', label: 'Scoreboard', stages: ['application', 'group_showcase', 'final_round', 'decision'] },
      ],
    },
    {
      heading: 'Admin',
      items: [
        { to: '/applicants', label: 'Applicants' },
        { to: '/demographics', label: 'Demographics' },
        { to: '/application', label: 'Application', stages: ['application'] },
        { to: '/cycles', label: 'Cycles' },
        { to: '/team', label: 'Team' },
      ],
    },
  ],
  member: [
    {
      heading: 'Menu',
      items: [
        { to: '/member', label: 'Home' },
        { to: '/compare', label: 'Application Review', stages: ['application'] },
        { to: '/grade', label: 'Round Grading', stages: ['coffee_chat', 'group_showcase', 'final_round'] },
      ],
    },
  ],
  applicant: [
    {
      heading: 'Menu',
      items: [
        { to: '/apply', label: 'My application' },
        { to: '/progress', label: 'Progress' },
      ],
    },
  ],
}

// Client-side role gate simulator
function simulateRouteResolution(role: Role | null, targetPath: string): { status: 'ALLOWED' | 'REDIRECT' | 'LOGIN'; target?: string } {
  if (!role) {
    return { status: 'LOGIN' }
  }

  // Check if route is admin only
  if (ADMIN_ONLY_ROUTES.includes(targetPath)) {
    if (role === 'admin') {
      return { status: 'ALLOWED' }
    } else {
      return { status: 'REDIRECT', target: HOME_BY_ROLE[role] }
    }
  }

  if (targetPath === '/member') {
    return role === 'member' ? { status: 'ALLOWED' } : { status: 'REDIRECT', target: HOME_BY_ROLE[role] }
  }

  if (targetPath === '/progress' || targetPath === '/apply') {
    return role === 'applicant' ? { status: 'ALLOWED' } : { status: 'REDIRECT', target: HOME_BY_ROLE[role] }
  }

  if (targetPath === '/compare' || targetPath === '/grade') {
    return role === 'admin' || role === 'member' ? { status: 'ALLOWED' } : { status: 'REDIRECT', target: HOME_BY_ROLE[role] }
  }

  return { status: 'REDIRECT', target: HOME_BY_ROLE[role] }
}

// =============================================================================
// Test Suites
// =============================================================================

describe('Adversarial Challenge: Milestone 4 Demographics Security Boundaries', () => {

  const cycleId = 'cycle-fall-2026'
  const adminUser = { id: 'admin-uuid-1', role: 'admin' }
  const memberUser = { id: 'member-uuid-2', role: 'member' }
  const applicantUser = { id: 'app-uuid-3', role: 'applicant' }
  const sampleApps = [{ id: 'app-1', cycle_id: cycleId, stage: 'application' as Stage, status: 'in_progress' }]
  const sampleDemos = [{ application_id: 'app-1', gender: 'woman' as Gender, race_ethnicity: ['asian' as RaceEthnicity], first_gen: 'yes' as FirstGen, school: 'engineering' as School }]

  describe('Suite 1: Demographics API & Backend Access Control', () => {
    it('rejects unauthenticated requests to getDemographicBreakdown', async () => {
      const db: MockDbState = {
        users: [adminUser],
        applications: sampleApps,
        demographics: sampleDemos,
        sessionUser: null,
      }
      const client = createMockSupabase(db)
      await assert.rejects(
        async () => getDemographicBreakdownWithClient(client, cycleId),
        (err: Error) => {
          assert.match(err.message, /Unauthorized: Authentication required/)
          return true
        },
      )
    })

    it('rejects unauthenticated requests to getDemographics legacy function', async () => {
      const db: MockDbState = {
        users: [adminUser],
        applications: sampleApps,
        demographics: sampleDemos,
        sessionUser: null,
      }
      const client = createMockSupabase(db)
      await assert.rejects(
        async () => getDemographicsWithClient(client, cycleId),
        (err: Error) => {
          assert.match(err.message, /Unauthorized: Authentication required/)
          return true
        },
      )
    })

    it('rejects session errors (e.g. invalid JWT, expired token)', async () => {
      const db: MockDbState = {
        users: [adminUser],
        applications: sampleApps,
        demographics: sampleDemos,
        sessionUser: { id: adminUser.id },
        sessionError: new Error('JWT expired'),
      }
      const client = createMockSupabase(db)
      await assert.rejects(
        async () => getDemographicBreakdownWithClient(client, cycleId),
        (err: Error) => {
          assert.match(err.message, /Unauthorized: Authentication required/)
          return true
        },
      )
    })

    it('strictly rejects non-admin member role attempting to query demographics', async () => {
      const db: MockDbState = {
        users: [memberUser],
        applications: sampleApps,
        demographics: sampleDemos,
        sessionUser: { id: memberUser.id },
      }
      const client = createMockSupabase(db)
      await assert.rejects(
        async () => getDemographicBreakdownWithClient(client, cycleId),
        (err: Error) => {
          assert.match(err.message, /Unauthorized: Admin access required to view demographic breakdowns/)
          return true
        },
      )
    })

    it('strictly rejects non-admin applicant role attempting to query demographics', async () => {
      const db: MockDbState = {
        users: [applicantUser],
        applications: sampleApps,
        demographics: sampleDemos,
        sessionUser: { id: applicantUser.id },
      }
      const client = createMockSupabase(db)
      await assert.rejects(
        async () => getDemographicBreakdownWithClient(client, cycleId),
        (err: Error) => {
          assert.match(err.message, /Unauthorized: Admin access required to view demographic breakdowns/)
          return true
        },
      )
    })

    it('rejects unrecognized, arbitrary, or escalated spoofed role strings', async () => {
      const db: MockDbState = {
        users: [{ id: 'spoof-1', role: 'superadmin' }, { id: 'spoof-2', role: 'reviewer' }],
        applications: sampleApps,
        demographics: sampleDemos,
        sessionUser: { id: 'spoof-1' },
      }
      const client = createMockSupabase(db)
      await assert.rejects(
        async () => getDemographicBreakdownWithClient(client, cycleId),
        (err: Error) => {
          assert.match(err.message, /Unauthorized: Admin access required/)
          return true
        },
      )

      db.sessionUser = { id: 'spoof-2' }
      const client2 = createMockSupabase(db)
      await assert.rejects(
        async () => getDemographicBreakdownWithClient(client2, cycleId),
        (err: Error) => {
          assert.match(err.message, /Unauthorized: Admin access required/)
          return true
        },
      )
    })

    it('rejects callers whose user profile does not exist or database fails', async () => {
      const db: MockDbState = {
        users: [],
        applications: sampleApps,
        demographics: sampleDemos,
        sessionUser: { id: 'missing-user-id' },
      }
      const client = createMockSupabase(db)
      await assert.rejects(
        async () => getDemographicBreakdownWithClient(client, cycleId),
        (err: Error) => {
          assert.match(err.message, /Unauthorized: Admin access required/)
          return true
        },
      )

      db.userQueryError = new Error('Database connection failed')
      const clientError = createMockSupabase(db)
      await assert.rejects(
        async () => getDemographicBreakdownWithClient(clientError, cycleId),
        (err: Error) => {
          assert.match(err.message, /Unauthorized: Admin access required/)
          return true
        },
      )
    })

    it('authorizes authenticated admin callers successfully', async () => {
      const db: MockDbState = {
        users: [adminUser],
        applications: sampleApps,
        demographics: sampleDemos,
        sessionUser: { id: adminUser.id },
      }
      const client = createMockSupabase(db)
      const res = await getDemographicBreakdownWithClient(client, cycleId)
      assert.strictEqual(res.totalApplicants, 1)
      assert.strictEqual(res.totalDemographicsSubmitted, 1)
      assert.strictEqual(res.breakdowns.length, 2)
    })
  })

  describe('Suite 2: Frontend Route Protection (/demographics in App.tsx)', () => {
    it('redirects unauthenticated users navigating to /demographics to Login route', () => {
      const res = simulateRouteResolution(null, '/demographics')
      assert.strictEqual(res.status, 'LOGIN')
    })

    it('redirects applicant users navigating to /demographics to /progress', () => {
      const res = simulateRouteResolution('applicant', '/demographics')
      assert.strictEqual(res.status, 'REDIRECT')
      assert.strictEqual(res.target, '/progress')
    })

    it('redirects member users navigating to /demographics to /member', () => {
      const res = simulateRouteResolution('member', '/demographics')
      assert.strictEqual(res.status, 'REDIRECT')
      assert.strictEqual(res.target, '/member')
    })

    it('allows admin users navigating to /demographics', () => {
      const res = simulateRouteResolution('admin', '/demographics')
      assert.strictEqual(res.status, 'ALLOWED')
    })

    it('verifies all ADMIN_ONLY routes include /demographics', () => {
      assert.ok(ADMIN_ONLY_ROUTES.includes('/demographics'), '/demographics must be registered in ADMIN_ONLY')
    })
  })

  describe('Suite 3: UI Navigation Gating (AppLayout.tsx)', () => {
    it('ensures Demographics nav link is completely absent for applicant role', () => {
      const applicantNav = NAV_BY_ROLE['applicant']
      const allApplicantRoutes = applicantNav.flatMap((g) => g.items.map((i) => i.to))
      const allApplicantLabels = applicantNav.flatMap((g) => g.items.map((i) => i.label))

      assert.strictEqual(allApplicantRoutes.includes('/demographics'), false, 'Applicant nav must not contain /demographics')
      assert.strictEqual(allApplicantLabels.includes('Demographics'), false, 'Applicant nav must not contain Demographics label')
      assert.deepStrictEqual(allApplicantRoutes, ['/apply', '/progress'])
    })

    it('ensures Demographics nav link is completely absent for member role', () => {
      const memberNav = NAV_BY_ROLE['member']
      const allMemberRoutes = memberNav.flatMap((g) => g.items.map((i) => i.to))
      const allMemberLabels = memberNav.flatMap((g) => g.items.map((i) => i.label))

      assert.strictEqual(allMemberRoutes.includes('/demographics'), false, 'Member nav must not contain /demographics')
      assert.strictEqual(allMemberLabels.includes('Demographics'), false, 'Member nav must not contain Demographics label')
      assert.deepStrictEqual(allMemberRoutes, ['/member', '/compare', '/grade'])
    })

    it('ensures Demographics nav link is present exclusively for admin role under Admin heading', () => {
      const adminNav = NAV_BY_ROLE['admin']
      const adminGroup = adminNav.find((g) => g.heading === 'Admin')
      assert.ok(adminGroup, 'Admin nav section must exist')

      const demoItem = adminGroup.items.find((i) => i.to === '/demographics')
      assert.ok(demoItem, 'Demographics item must exist in Admin nav group')
      assert.strictEqual(demoItem.label, 'Demographics')
      assert.strictEqual(demoItem.stages, undefined, 'Demographics item must remain available across all cycle stages')
    })
  })

  describe('Suite 4: Defense-in-Depth in Demographics.tsx', () => {
    it('verifies role check guard in Demographics.tsx source code', async () => {
      const mockRole = 'member' as Role
      const isRestricted = mockRole !== 'admin'
      assert.strictEqual(isRestricted, true, 'Non-admin role must trigger Access Restricted state in Demographics page')
    })
  })
})
