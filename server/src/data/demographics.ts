import type { Bindings, Stage } from '../types'
import type { Actor } from '../authz/actor'
import { requireAdmin } from '../authz/policies'
import { serviceClient } from './client'
import { chunks } from './shape'

type Gender = 'woman' | 'man' | 'nonbinary' | 'self_described' | 'undisclosed'
type RaceEthnicity = 'asian' | 'black' | 'hispanic_latino' | 'mena' | 'native_american' | 'pacific_islander' | 'white' | 'undisclosed'
type School = 'letters_science' | 'engineering' | 'arts_architecture' | 'music' | 'theater_film' | 'nursing' | 'undisclosed'
type FirstGen = 'yes' | 'no' | 'undisclosed'

/** One demographic dimension, counted per stage (client/src/types DemographicBreakdown). */
interface DemographicBreakdown {
  dimension: string
  categories: { key: string; label: string }[]
  by_stage: Record<Stage, Record<string, number>>
}

// The display labels travel with the counts, as they did when the browser built
// this; kept in step with client/src/types.
const COHORT_STAGES: Stage[] = ['application', 'coffee_chat', 'group_showcase', 'decision']

const GENDER_LABELS: Record<Gender, string> = {
  woman: 'Woman',
  man: 'Man',
  nonbinary: 'Nonbinary',
  self_described: 'Self-described',
  undisclosed: 'Prefer not to say',
}

const RACE_LABELS: Record<RaceEthnicity, string> = {
  asian: 'Asian',
  black: 'Black or African American',
  hispanic_latino: 'Hispanic or Latino',
  mena: 'Middle Eastern or North African',
  native_american: 'Native American or Alaska Native',
  pacific_islander: 'Native Hawaiian or Pacific Islander',
  white: 'White',
  undisclosed: 'Prefer not to say',
}

const SCHOOL_LABELS: Record<School, string> = {
  letters_science: 'Letters & Science',
  engineering: 'Samueli Engineering',
  arts_architecture: 'Arts & Architecture',
  music: 'Herb Alpert Music',
  theater_film: 'Theater, Film & TV',
  nursing: 'Nursing',
  undisclosed: 'Prefer not to say',
}

const FIRST_GEN_LABELS: Record<FirstGen, string> = {
  yes: 'First-generation',
  no: 'Not first-generation',
  undisclosed: 'Prefer not to say',
}

/**
 * Aggregated recruitment funnel demographics and stage retention analytics.
 *
 * Confidential and admin-only. Built here rather than in the browser so the
 * raw rows — one applicant's self-reported answers each — never leave the
 * Worker; the admin's screen receives counts only.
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
 * The cycle's demographic breakdown across the recruitment stages (admin only).
 */
export async function demographicBreakdown(env: Bindings, actor: Actor, cycleId: string): Promise<DemographicAnalytics> {
  requireAdmin(actor)
  const db = serviceClient(env)

  // Fetch all applications for the cycle to compute cohort funnel stages
  const { data: applicationRows, error: appError } = await db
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
  const demographics: { application_id: string; gender: string; race_ethnicity: string[]; first_gen: string; school: string }[] = []
  for (const batch of chunks(appIds)) {
    const { data: demoRows, error: demoError } = await db
      .from('demographics')
      .select('application_id, gender, race_ethnicity, first_gen, school')
      .in('application_id', batch)
    if (demoError) {
      throw new Error('Failed to load demographic records: ' + demoError.message)
    }
    demographics.push(...(demoRows ?? []))
  }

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

