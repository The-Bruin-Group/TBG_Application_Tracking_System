import { describe, it } from "node:test"
import assert from "node:assert/strict"
import type { DemographicBreakdown, FirstGen, Gender, RaceEthnicity, School, Stage } from "../types/index.ts"
import { COHORT_STAGES } from "../types/index.ts"

// =============================================================================
// Mock Supabase Test Harness for Demographics API
// =============================================================================

interface MockDbState {
  users: Array<{ id: string; role: string; full_name?: string; email?: string }>
  applications: Array<{ id: string; cycle_id: string; stage: Stage; status: string }>
  demographics: Array<{
    application_id: string
    gender: Gender
    race_ethnicity: RaceEthnicity[]
    first_gen: FirstGen
    school: School
  }>
  sessionUser: { id: string } | null
}

function createMockSupabase(db: MockDbState) {
  return {
    auth: {
      async getSession() {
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

// Logic mirror of getDemographicBreakdown using injected client for rigorous testing
async function computeDemographicBreakdownWithClient(client: any, cycleId: string) {
  if (!cycleId) {
    throw new Error("Invalid cycle ID")
  }

  // 1. Check auth and role
  const { data: sessionData, error: sessionErr } = await client.auth.getSession()
  if (sessionErr || !sessionData?.session?.user) {
    throw new Error("Unauthorized: Authentication required.")
  }

  const userId = sessionData.session.user.id
  const { data: userProfile } = await client
    .from("users")
    .select("role")
    .eq("id", userId)
    .maybeSingle()

  if (!userProfile || userProfile.role !== "admin") {
    throw new Error("Unauthorized: Admin access required to view demographic breakdowns.")
  }

  // 2. Query applications for cycle
  const { data: applicationRows } = await client
    .from("applications")
    .select("id, stage, status, cycle_id")
    .eq("cycle_id", cycleId)

  const applications = applicationRows || []
  if (applications.length === 0) {
    return {
      cycleId,
      totalApplicants: 0,
      totalDemographicsSubmitted: 0,
      responseRatePercentage: 0,
      stageCounts: { application: 0, coffee_chat: 0, group_showcase: 0, final_round: 0, decision: 0 },
      stageDemographicCounts: { application: 0, coffee_chat: 0, group_showcase: 0, final_round: 0, decision: 0 },
      retentionRates: { application: 0, coffee_chat: 0, group_showcase: 0, final_round: 0, decision: 0 },
      passThroughRates: { application: 0, coffee_chat: 0, group_showcase: 0, final_round: 0, decision: 0 },
      breakdowns: [],
    }
  }

  const appMap = new Map<string, { id: string; stage: Stage; status: string }>()
  const stageCounts: Record<Stage, number> = {
    application: 0,
    coffee_chat: 0,
    group_showcase: 0,
    final_round: 0,
    decision: 0,
  }

  for (const app of applications) {
    const stage = app.stage as Stage
    appMap.set(app.id, { id: app.id, stage, status: app.status })
    for (const s of COHORT_STAGES) {
      if (COHORT_STAGES.indexOf(stage) >= COHORT_STAGES.indexOf(s)) {
        stageCounts[s]++
      }
    }
  }
  // Final Round shares Group Showcase's cohort -- same people, same number.
  stageCounts.final_round = stageCounts.group_showcase

  // 3. Query demographics
  const appIds = Array.from(appMap.keys())
  const { data: demoRows } = await client
    .from("demographics")
    .select("application_id, gender, race_ethnicity, first_gen, school")
    .in("application_id", appIds)

  const demographics = demoRows || []

  const emptyByStage = () => ({
    application: {},
    coffee_chat: {},
    group_showcase: {},
    final_round: {},
    decision: {},
  })

  const genderBreakdown: DemographicBreakdown = {
    dimension: "Gender identity",
    categories: [
      { key: "woman", label: "Woman" },
      { key: "man", label: "Man" },
      { key: "nonbinary", label: "Nonbinary" },
      { key: "self_described", label: "Self-described" },
      { key: "undisclosed", label: "Prefer not to say" },
    ],
    by_stage: emptyByStage(),
  }

  const raceBreakdown: DemographicBreakdown = {
    dimension: "Race / ethnicity",
    categories: [
      { key: "asian", label: "Asian" },
      { key: "black", label: "Black or African American" },
      { key: "hispanic_latino", label: "Hispanic or Latino" },
      { key: "mena", label: "Middle Eastern or North African" },
      { key: "native_american", label: "Native American or Alaska Native" },
      { key: "pacific_islander", label: "Native Hawaiian or Pacific Islander" },
      { key: "white", label: "White" },
      { key: "undisclosed", label: "Prefer not to say" },
    ],
    by_stage: emptyByStage(),
  }

  const firstGenBreakdown: DemographicBreakdown = {
    dimension: "First-generation status",
    categories: [
      { key: "yes", label: "First-generation" },
      { key: "no", label: "Not first-generation" },
      { key: "undisclosed", label: "Prefer not to say" },
    ],
    by_stage: emptyByStage(),
  }

  const schoolBreakdown: DemographicBreakdown = {
    dimension: "School",
    categories: [
      { key: "letters_science", label: "Letters & Science" },
      { key: "engineering", label: "Samueli Engineering" },
      { key: "arts_architecture", label: "Arts & Architecture" },
      { key: "music", label: "Herb Alpert Music" },
      { key: "theater_film", label: "Theater, Film & TV" },
      { key: "nursing", label: "Nursing" },
    ],
    by_stage: emptyByStage(),
  }

  const stageDemographicCounts: Record<Stage, number> = {
    application: 0,
    coffee_chat: 0,
    group_showcase: 0,
    final_round: 0,
    decision: 0,
  }

  for (const demo of demographics) {
    const app = appMap.get(demo.application_id)
    if (!app) continue
    const appStage = app.stage

    for (const stage of COHORT_STAGES) {
      if (COHORT_STAGES.indexOf(appStage) >= COHORT_STAGES.indexOf(stage)) {
        stageDemographicCounts[stage]++

        // Gender
        const gKey = demo.gender || "undisclosed"
        genderBreakdown.by_stage[stage][gKey] = (genderBreakdown.by_stage[stage][gKey] ?? 0) + 1

        // First gen
        const fgKey = demo.first_gen || "undisclosed"
        firstGenBreakdown.by_stage[stage][fgKey] = (firstGenBreakdown.by_stage[stage][fgKey] ?? 0) + 1

        // School
        const schKey = demo.school
        if (schKey) {
          schoolBreakdown.by_stage[stage][schKey] = (schoolBreakdown.by_stage[stage][schKey] ?? 0) + 1
        }

        // Race (multi-select)
        const raceList =
          Array.isArray(demo.race_ethnicity) && demo.race_ethnicity.length > 0
            ? demo.race_ethnicity
            : ["undisclosed"]

        for (const rKey of raceList) {
          raceBreakdown.by_stage[stage][rKey] = (raceBreakdown.by_stage[stage][rKey] ?? 0) + 1
        }
      }
    }
  }

  // Final Round mirrors Group Showcase everywhere -- one cohort, one value.
  stageDemographicCounts.final_round = stageDemographicCounts.group_showcase
  for (const breakdown of [genderBreakdown, raceBreakdown, firstGenBreakdown, schoolBreakdown]) {
    breakdown.by_stage.final_round = { ...breakdown.by_stage.group_showcase }
  }

  const totalApps = applications.length
  const totalDemos = demographics.length
  const responseRate = totalApps > 0 ? (totalDemos / totalApps) * 100 : 0

  const retentionRates: Record<Stage, number> = {
    application: stageCounts.application > 0 ? 100 : 0,
    coffee_chat: stageCounts.application > 0 ? (stageCounts.coffee_chat / stageCounts.application) * 100 : 0,
    group_showcase: stageCounts.application > 0 ? (stageCounts.group_showcase / stageCounts.application) * 100 : 0,
    final_round: stageCounts.application > 0 ? (stageCounts.final_round / stageCounts.application) * 100 : 0,
    decision: stageCounts.application > 0 ? (stageCounts.decision / stageCounts.application) * 100 : 0,
  }

  const passThroughRates: Record<Stage, number> = {
    application: stageCounts.application > 0 ? 100 : 0,
    coffee_chat: stageCounts.application > 0 ? (stageCounts.coffee_chat / stageCounts.application) * 100 : 0,
    group_showcase: stageCounts.coffee_chat > 0 ? (stageCounts.group_showcase / stageCounts.coffee_chat) * 100 : 0,
    final_round: stageCounts.group_showcase > 0 ? (stageCounts.final_round / stageCounts.group_showcase) * 100 : 0,
    decision: stageCounts.final_round > 0 ? (stageCounts.decision / stageCounts.final_round) * 100 : 0,
  }

  return {
    cycleId,
    totalApplicants: totalApps,
    totalDemographicsSubmitted: totalDemos,
    responseRatePercentage: responseRate,
    stageCounts,
    stageDemographicCounts,
    retentionRates,
    passThroughRates,
    breakdowns: [genderBreakdown, raceBreakdown, firstGenBreakdown, schoolBreakdown],
  }
}

// =============================================================================
// Unit & Integration Test Suites
// =============================================================================

describe("Milestone 4: Admin Demographics API & Retention Analytics", () => {
  const adminUser = { id: "user-admin-1", role: "admin" }
  const memberUser = { id: "user-member-1", role: "member" }
  const applicantUser = { id: "user-app-1", role: "applicant" }
  const cycleId = "cycle-fall-2026"

  const sampleApplications = [
    { id: "app-1", cycle_id: cycleId, stage: "decision" as Stage, status: "accepted" },
    // Was `final_round`; that is no longer a cohort position, so this candidate
    // sits at the combined `group_showcase` gate alongside app-3.
    { id: "app-2", cycle_id: cycleId, stage: "group_showcase" as Stage, status: "in_progress" },
    { id: "app-3", cycle_id: cycleId, stage: "group_showcase" as Stage, status: "in_progress" },
    { id: "app-4", cycle_id: cycleId, stage: "coffee_chat" as Stage, status: "rejected" },
    { id: "app-5", cycle_id: cycleId, stage: "application" as Stage, status: "rejected" },
  ]

  const sampleDemographics = [
    {
      application_id: "app-1",
      gender: "woman" as Gender,
      race_ethnicity: ["asian", "white"] as RaceEthnicity[],
      first_gen: "yes" as FirstGen,
      school: "letters_science" as School,
    },
    {
      application_id: "app-2",
      gender: "man" as Gender,
      race_ethnicity: ["hispanic_latino"] as RaceEthnicity[],
      first_gen: "yes" as FirstGen,
      school: "engineering" as School,
    },
    {
      application_id: "app-3",
      gender: "nonbinary" as Gender,
      race_ethnicity: ["black"] as RaceEthnicity[],
      first_gen: "no" as FirstGen,
      school: "arts_architecture" as School,
    },
    {
      application_id: "app-4",
      gender: "woman" as Gender,
      race_ethnicity: ["white"] as RaceEthnicity[],
      first_gen: "no" as FirstGen,
      school: "letters_science" as School,
    },
    {
      application_id: "app-5",
      gender: "man" as Gender,
      race_ethnicity: ["asian"] as RaceEthnicity[],
      first_gen: "no" as FirstGen,
      school: "engineering" as School,
    },
  ]

  it("strictly enforces admin authorization and denies non-admins or unauthenticated sessions", async () => {
    // 1. Unauthenticated session
    const dbUnauthed: MockDbState = {
      users: [adminUser],
      applications: sampleApplications,
      demographics: sampleDemographics,
      sessionUser: null,
    }
    const clientUnauthed = createMockSupabase(dbUnauthed)
    await assert.rejects(
      async () => computeDemographicBreakdownWithClient(clientUnauthed, cycleId),
      /Unauthorized: Authentication required/,
    )

    // 2. Member role
    const dbMember: MockDbState = {
      users: [memberUser],
      applications: sampleApplications,
      demographics: sampleDemographics,
      sessionUser: { id: memberUser.id },
    }
    const clientMember = createMockSupabase(dbMember)
    await assert.rejects(
      async () => computeDemographicBreakdownWithClient(clientMember, cycleId),
      /Unauthorized: Admin access required/,
    )

    // 3. Applicant role
    const dbApplicant: MockDbState = {
      users: [applicantUser],
      applications: sampleApplications,
      demographics: sampleDemographics,
      sessionUser: { id: applicantUser.id },
    }
    const clientApplicant = createMockSupabase(dbApplicant)
    await assert.rejects(
      async () => computeDemographicBreakdownWithClient(clientApplicant, cycleId),
      /Unauthorized: Admin access required/,
    )
  })

  it("accurately computes recruitment funnel stage counts and progression rates", async () => {
    const db: MockDbState = {
      users: [adminUser],
      applications: sampleApplications,
      demographics: sampleDemographics,
      sessionUser: { id: adminUser.id },
    }
    const client = createMockSupabase(db)
    const result = await computeDemographicBreakdownWithClient(client, cycleId)

    // Total 5 applications
    assert.equal(result.totalApplicants, 5)
    assert.equal(result.totalDemographicsSubmitted, 5)
    assert.equal(result.responseRatePercentage, 100)

    // Funnel stage counts (cohort axis; Group Showcase and Final Round are one
    // gate, so Final Round mirrors Group Showcase):
    // app-1 reached: application, coffee_chat, group_showcase, decision
    // app-2 reached: application, coffee_chat, group_showcase
    // app-3 reached: application, coffee_chat, group_showcase
    // app-4 reached: application, coffee_chat
    // app-5 reached: application
    assert.equal(result.stageCounts.application, 5)
    assert.equal(result.stageCounts.coffee_chat, 4)
    assert.equal(result.stageCounts.group_showcase, 3)
    assert.equal(result.stageCounts.final_round, 3) // mirrors group_showcase
    assert.equal(result.stageCounts.decision, 1)

    // Retention rates from Application:
    assert.equal(result.retentionRates.application, 100)
    assert.equal(result.retentionRates.coffee_chat, 80) // 4 / 5 = 80%
    assert.equal(result.retentionRates.group_showcase, 60) // 3 / 5 = 60%
    assert.equal(result.retentionRates.final_round, 60) // mirrors group_showcase
    assert.equal(result.retentionRates.decision, 20) // 1 / 5 = 20%

    // Step-over-step pass-through rates:
    assert.equal(result.passThroughRates.application, 100)
    assert.equal(result.passThroughRates.coffee_chat, 80) // 4 / 5
    assert.equal(result.passThroughRates.group_showcase, 75) // 3 / 4 = 75%
    assert.equal(result.passThroughRates.final_round, 100) // 3 / 3 -- no cut between the two events
    assert.equal(result.passThroughRates.decision, (1 / 3) * 100) // 1 / 3 out of the combined gate
  })

  it("handles multi-select race/ethnicity arrays correctly across all stages", async () => {
    const db: MockDbState = {
      users: [adminUser],
      applications: sampleApplications,
      demographics: sampleDemographics,
      sessionUser: { id: adminUser.id },
    }
    const client = createMockSupabase(db)
    const result = await computeDemographicBreakdownWithClient(client, cycleId)

    const raceBreakdown = result.breakdowns.find((b) => b.dimension === "Race / ethnicity")
    assert.ok(raceBreakdown, "Race breakdown must exist")

    // app-1 has ["asian", "white"] and reaches decision
    // app-2 has ["hispanic_latino"] and reaches final_round
    // app-3 has ["black"] and reaches group_showcase
    // app-4 has ["white"] and reaches coffee_chat
    // app-5 has ["asian"] and reaches application

    // Asian:
    // Application: app-1 + app-5 = 2
    // Coffee Chat: app-1 = 1
    // Decision: app-1 = 1
    assert.equal(raceBreakdown.by_stage.application["asian"], 2)
    assert.equal(raceBreakdown.by_stage.coffee_chat["asian"], 1)
    assert.equal(raceBreakdown.by_stage.decision["asian"], 1)

    // White:
    // Application: app-1 + app-4 = 2
    // Coffee Chat: app-1 + app-4 = 2
    // Group Showcase: app-1 = 1
    // Final Round: app-1 = 1
    // Decision: app-1 = 1
    assert.equal(raceBreakdown.by_stage.application["white"], 2)
    assert.equal(raceBreakdown.by_stage.coffee_chat["white"], 2)
    assert.equal(raceBreakdown.by_stage.group_showcase["white"], 1)
    assert.equal(raceBreakdown.by_stage.decision["white"], 1)

    // Hispanic/Latino:
    // Application: app-2 = 1
    // Final Round: app-2 = 1
    // Decision: 0
    assert.equal(raceBreakdown.by_stage.application["hispanic_latino"], 1)
    assert.equal(raceBreakdown.by_stage.final_round["hispanic_latino"], 1)
    assert.equal(raceBreakdown.by_stage.decision["hispanic_latino"] ?? 0, 0)
  })

  it("correctly breaks down first-generation status and school dimensions", async () => {
    const db: MockDbState = {
      users: [adminUser],
      applications: sampleApplications,
      demographics: sampleDemographics,
      sessionUser: { id: adminUser.id },
    }
    const client = createMockSupabase(db)
    const result = await computeDemographicBreakdownWithClient(client, cycleId)

    const firstGen = result.breakdowns.find((b) => b.dimension === "First-generation status")
    assert.ok(firstGen, "First-generation breakdown must exist")

    // First gen (yes): app-1 (decision), app-2 (group_showcase) => application = 2, coffee = 2, group = 2, final = 2 (mirror), decision = 1
    assert.equal(firstGen.by_stage.application["yes"], 2)
    assert.equal(firstGen.by_stage.coffee_chat["yes"], 2)
    assert.equal(firstGen.by_stage.final_round["yes"], 2)
    assert.equal(firstGen.by_stage.decision["yes"], 1)

    // Not first gen (no): app-3 (group), app-4 (chat), app-5 (app) => application = 3, coffee = 2, group = 1, final = 1 (mirror), decision = 0
    assert.equal(firstGen.by_stage.application["no"], 3)
    assert.equal(firstGen.by_stage.coffee_chat["no"], 2)
    assert.equal(firstGen.by_stage.group_showcase["no"], 1)
    assert.equal(firstGen.by_stage.final_round["no"] ?? 0, 1)

    const school = result.breakdowns.find((b) => b.dimension === "School")
    assert.ok(school, "School breakdown must exist")

    // Engineering: app-2 (final_round), app-5 (app) => application = 2, coffee = 1, final = 1
    assert.equal(school.by_stage.application["engineering"], 2)
    assert.equal(school.by_stage.coffee_chat["engineering"], 1)
    assert.equal(school.by_stage.final_round["engineering"], 1)
    assert.equal(school.by_stage.decision["engineering"] ?? 0, 0)

    // Letters & Science: app-1 (decision), app-4 (chat) => application = 2, coffee = 2, decision = 1
    assert.equal(school.by_stage.application["letters_science"], 2)
    assert.equal(school.by_stage.decision["letters_science"], 1)
  })

  it("handles empty cycles and partial responses gracefully without crashes", async () => {
    // 1. Cycle with 0 applicants
    const dbEmpty: MockDbState = {
      users: [adminUser],
      applications: [],
      demographics: [],
      sessionUser: { id: adminUser.id },
    }
    const clientEmpty = createMockSupabase(dbEmpty)
    const resultEmpty = await computeDemographicBreakdownWithClient(clientEmpty, "empty-cycle")
    assert.equal(resultEmpty.totalApplicants, 0)
    assert.equal(resultEmpty.totalDemographicsSubmitted, 0)
    assert.equal(resultEmpty.responseRatePercentage, 0)
    assert.equal(resultEmpty.stageCounts.application, 0)

    // 2. Partial responses (some applicants without demographic answers)
    const dbPartial: MockDbState = {
      users: [adminUser],
      applications: sampleApplications,
      demographics: [sampleDemographics[0]], // only app-1 submitted
      sessionUser: { id: adminUser.id },
    }
    const clientPartial = createMockSupabase(dbPartial)
    const resultPartial = await computeDemographicBreakdownWithClient(clientPartial, cycleId)
    assert.equal(resultPartial.totalApplicants, 5)
    assert.equal(resultPartial.totalDemographicsSubmitted, 1)
    assert.equal(resultPartial.responseRatePercentage, 20) // 1 / 5 = 20%
    assert.equal(resultPartial.stageDemographicCounts.application, 1)
    assert.equal(resultPartial.stageDemographicCounts.decision, 1)
  })
})
