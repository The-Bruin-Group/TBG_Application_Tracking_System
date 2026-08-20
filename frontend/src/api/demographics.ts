import { supabase } from '../lib/supabase'
import type {
  DemographicBreakdown,
  FirstGen,
  Gender,
  RaceEthnicity,
  School,
  Stage,
} from '../types'
import {
  COHORT_STAGES,
  FIRST_GEN_LABELS,
  GENDER_LABELS,
  RACE_LABELS,
  SCHOOL_LABELS,
} from '../types'

/**
 * Aggregated recruitment funnel demographics and stage retention analytics.
 *
 * Confidential and admin-only: Self-reported candidate demographics are never
 * shared with name-blind or interview reviewers.
 */

export interface DemographicAnalytics {
  cycleId: string
  totalApplicants: number
  totalDemographicsSubmitted: number
  responseRatePercentage: number
  stageCounts: Record<Stage, number>
  stageDemographicCounts: Record<Stage, number>
  retentionRates: Record<Stage, number>
  passThroughRates: Record<Stage, number>
  breakdowns: DemographicBreakdown[]
}

function emptyByStage(): Record<Stage, Record<string, number>> {
  return {
    application: {},
    coffee_chat: {},
    group_showcase: {},
    final_round: {},
    decision: {},
  }
}

/**
 * Verifies that the active authenticated user has admin privileges.
 * Throws an explicit error if unauthenticated or unauthorized.
 */
export async function assertAdminPrivilege(): Promise<void> {
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession()
  if (sessionError || !sessionData?.session?.user) {
    throw new Error('Unauthorized: Authentication required.')
  }

  const userId = sessionData.session.user.id
  const { data: userProfile, error: profileError } = await supabase
    .from('users')
    .select('role')
    .eq('id', userId)
    .maybeSingle()

  if (profileError || !userProfile || userProfile.role !== 'admin') {
    throw new Error('Unauthorized: Admin access required to view demographic breakdowns.')
  }
}

/**
 * Builds empty demographic analytics structure for initial/empty states.
 */
function buildEmptyAnalytics(cycleId: string): DemographicAnalytics {
  const zeroStageCounts: Record<Stage, number> = {
    application: 0,
    coffee_chat: 0,
    group_showcase: 0,
    final_round: 0,
    decision: 0,
  }

  const genderBreakdown: DemographicBreakdown = {
    dimension: 'Gender identity',
    categories: (['woman', 'man', 'nonbinary', 'self_described', 'undisclosed'] as const).map(
      (key) => ({ key, label: GENDER_LABELS[key] }),
    ),
    by_stage: emptyByStage(),
  }

  const raceBreakdown: DemographicBreakdown = {
    dimension: 'Race / ethnicity',
    categories: (
      [
        'asian',
        'black',
        'hispanic_latino',
        'mena',
        'native_american',
        'pacific_islander',
        'white',
        'undisclosed',
      ] as const
    ).map((key) => ({ key, label: RACE_LABELS[key] })),
    by_stage: emptyByStage(),
  }

  const firstGenBreakdown: DemographicBreakdown = {
    dimension: 'First-generation status',
    categories: (['yes', 'no', 'undisclosed'] as const).map((key) => ({
      key,
      label: FIRST_GEN_LABELS[key],
    })),
    by_stage: emptyByStage(),
  }

  const schoolBreakdown: DemographicBreakdown = {
    dimension: 'School',
    categories: (
      [
        'letters_science',
        'engineering',
        'arts_architecture',
        'music',
        'theater_film',
        'nursing',
      ] as const
    ).map((key) => ({ key, label: SCHOOL_LABELS[key] })),
    by_stage: emptyByStage(),
  }

  return {
    cycleId,
    totalApplicants: 0,
    totalDemographicsSubmitted: 0,
    responseRatePercentage: 0,
    stageCounts: { ...zeroStageCounts },
    stageDemographicCounts: { ...zeroStageCounts },
    retentionRates: {
      application: 0,
      coffee_chat: 0,
      group_showcase: 0,
      final_round: 0,
      decision: 0,
    },
    passThroughRates: {
      application: 0,
      coffee_chat: 0,
      group_showcase: 0,
      final_round: 0,
      decision: 0,
    },
    breakdowns: [genderBreakdown, raceBreakdown, firstGenBreakdown, schoolBreakdown],
  }
}

/**
 * Queries live Supabase demographic and application tables for the specified cycle.
 * Strictly verifies admin role and returns aggregated breakdown across all 5 recruitment stages.
 */
export async function getDemographicBreakdown(cycleId: string): Promise<DemographicAnalytics> {
  if (!cycleId) {
    return buildEmptyAnalytics('')
  }

  // 1. Verify admin privilege at the application boundary
  await assertAdminPrivilege()

  // 2. Fetch all applications for the cycle to compute cohort funnel stages
  const { data: applicationRows, error: appError } = await supabase
    .from('applications')
    .select('id, stage, status, cycle_id')
    .eq('cycle_id', cycleId)

  if (appError) {
    throw new Error('Failed to load cycle applications: ' + appError.message)
  }

  const applications = applicationRows ?? []
  if (applications.length === 0) {
    return buildEmptyAnalytics(cycleId)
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
    // Cumulative "reached each stage" over the cohort axis. Group Showcase and
    // Final Round are one gate, so we count over COHORT_STAGES and mirror the
    // Final Round value onto Group Showcase below.
    for (const s of COHORT_STAGES) {
      if (COHORT_STAGES.indexOf(stage) >= COHORT_STAGES.indexOf(s)) {
        stageCounts[s]++
      }
    }
  }
  // Final Round shares Group Showcase's cohort -- same people, same number.
  stageCounts.final_round = stageCounts.group_showcase

  // 3. Query demographics table for applications belonging to this cycle
  const appIds = Array.from(appMap.keys())
  const { data: demoRows, error: demoError } = await supabase
    .from('demographics')
    .select('application_id, gender, race_ethnicity, first_gen, school')
    .in('application_id', appIds)

  if (demoError) {
    throw new Error('Failed to load demographic records: ' + demoError.message)
  }

  const demographics = demoRows ?? []

  // 4. Initialize breakdowns
  const genderBreakdown: DemographicBreakdown = {
    dimension: 'Gender identity',
    categories: (['woman', 'man', 'nonbinary', 'self_described', 'undisclosed'] as const).map(
      (key) => ({ key, label: GENDER_LABELS[key] }),
    ),
    by_stage: emptyByStage(),
  }

  const raceBreakdown: DemographicBreakdown = {
    dimension: 'Race / ethnicity',
    categories: (
      [
        'asian',
        'black',
        'hispanic_latino',
        'mena',
        'native_american',
        'pacific_islander',
        'white',
        'undisclosed',
      ] as const
    ).map((key) => ({ key, label: RACE_LABELS[key] })),
    by_stage: emptyByStage(),
  }

  const firstGenBreakdown: DemographicBreakdown = {
    dimension: 'First-generation status',
    categories: (['yes', 'no', 'undisclosed'] as const).map((key) => ({
      key,
      label: FIRST_GEN_LABELS[key],
    })),
    by_stage: emptyByStage(),
  }

  const schoolBreakdown: DemographicBreakdown = {
    dimension: 'School',
    categories: (
      [
        'letters_science',
        'engineering',
        'arts_architecture',
        'music',
        'theater_film',
        'nursing',
      ] as const
    ).map((key) => ({ key, label: SCHOOL_LABELS[key] })),
    by_stage: emptyByStage(),
  }

  const stageDemographicCounts: Record<Stage, number> = {
    application: 0,
    coffee_chat: 0,
    group_showcase: 0,
    final_round: 0,
    decision: 0,
  }

  // 5. Aggregate demographic dimensions per funnel stage
  for (const demo of demographics) {
    const app = appMap.get(demo.application_id)
    if (!app) continue
    const appStage = app.stage

    for (const stage of COHORT_STAGES) {
      if (COHORT_STAGES.indexOf(appStage) >= COHORT_STAGES.indexOf(stage)) {
        stageDemographicCounts[stage]++

        // Gender identity
        const gKey = (demo.gender as Gender) || 'undisclosed'
        genderBreakdown.by_stage[stage][gKey] =
          (genderBreakdown.by_stage[stage][gKey] ?? 0) + 1

        // First-generation status
        const fgKey = (demo.first_gen as FirstGen) || 'undisclosed'
        firstGenBreakdown.by_stage[stage][fgKey] =
          (firstGenBreakdown.by_stage[stage][fgKey] ?? 0) + 1

        // School
        const schKey = demo.school as School
        if (schKey) {
          schoolBreakdown.by_stage[stage][schKey] =
            (schoolBreakdown.by_stage[stage][schKey] ?? 0) + 1
        }

        // Race / ethnicity (multi-select / array handling)
        const raceList =
          Array.isArray(demo.race_ethnicity) && demo.race_ethnicity.length > 0
            ? (demo.race_ethnicity as RaceEthnicity[])
            : (['undisclosed'] as RaceEthnicity[])

        for (const rKey of raceList) {
          raceBreakdown.by_stage[stage][rKey] =
            (raceBreakdown.by_stage[stage][rKey] ?? 0) + 1
        }
      }
    }
  }

  // Final Round mirrors Group Showcase everywhere -- one cohort, one value.
  stageDemographicCounts.final_round = stageDemographicCounts.group_showcase
  for (const breakdown of [genderBreakdown, raceBreakdown, firstGenBreakdown, schoolBreakdown]) {
    breakdown.by_stage.final_round = { ...breakdown.by_stage.group_showcase }
  }

  // 6. Compute retention and stage-over-stage pass-through rates
  const totalApps = applications.length
  const totalDemos = demographics.length
  const responseRate = totalApps > 0 ? (totalDemos / totalApps) * 100 : 0

  const retentionRates: Record<Stage, number> = {
    application: stageCounts.application > 0 ? 100 : 0,
    coffee_chat:
      stageCounts.application > 0
        ? (stageCounts.coffee_chat / stageCounts.application) * 100
        : 0,
    group_showcase:
      stageCounts.application > 0
        ? (stageCounts.group_showcase / stageCounts.application) * 100
        : 0,
    final_round:
      stageCounts.application > 0
        ? (stageCounts.final_round / stageCounts.application) * 100
        : 0,
    decision:
      stageCounts.application > 0
        ? (stageCounts.decision / stageCounts.application) * 100
        : 0,
  }

  const passThroughRates: Record<Stage, number> = {
    application: stageCounts.application > 0 ? 100 : 0,
    coffee_chat:
      stageCounts.application > 0
        ? (stageCounts.coffee_chat / stageCounts.application) * 100
        : 0,
    group_showcase:
      stageCounts.coffee_chat > 0
        ? (stageCounts.group_showcase / stageCounts.coffee_chat) * 100
        : 0,
    final_round:
      stageCounts.group_showcase > 0
        ? (stageCounts.final_round / stageCounts.group_showcase) * 100
        : 0,
    decision:
      stageCounts.final_round > 0
        ? (stageCounts.decision / stageCounts.final_round) * 100
        : 0,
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

/**
 * Returns raw breakdowns array matching the legacy getDemographics signature.
 */
export async function getDemographics(cycleId: string): Promise<DemographicBreakdown[]> {
  const analytics = await getDemographicBreakdown(cycleId)
  return analytics.breakdowns
}
