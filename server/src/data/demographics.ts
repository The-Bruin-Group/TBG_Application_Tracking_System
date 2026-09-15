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

type AppRow = { id: string; stage: string }
type DemoRow = { application_id: string; gender: string; race_ethnicity: string[]; first_gen: string; school: string }

const zeroByStage = (): Record<Stage, number> => ({
  application: 0,
  coffee_chat: 0,
  group_showcase: 0,
  final_round: 0,
  decision: 0,
})

function breakdown<K extends string>(dimension: string, labels: Record<K, string>, keys: readonly K[]): DemographicBreakdown {
  return {
    dimension,
    categories: keys.map((key) => ({ key, label: labels[key] })),
    by_stage: { application: {}, coffee_chat: {}, group_showcase: {}, final_round: {}, decision: {} },
  }
}

/** `part` as a percentage of `whole`, or 0 when there is no whole. */
const pct = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : 0)

/**
 * The funnel and its demographic split, from the cycle's applications and the
 * answers given. Someone counts at every round up to the one they reached;
 * Final Round shares Group Showcase's cohort, so it carries the same numbers.
 */
export function computeDemographics(cycleId: string, applications: AppRow[], demographics: DemoRow[]): DemographicAnalytics {
  // A stage off the cohort axis (the schema forbids applications at final_round)
  // reaches no round, rather than being counted as an early one.
  const reached = (stage: string, round: Stage) =>
    COHORT_STAGES.indexOf(stage as Stage) >= COHORT_STAGES.indexOf(round)

  const stageById = new Map(applications.map((a) => [a.id, a.stage]))
  const stageCounts = zeroByStage()
  for (const app of applications) {
    for (const round of COHORT_STAGES) if (reached(app.stage, round)) stageCounts[round]++
  }
  stageCounts.final_round = stageCounts.group_showcase

  const gender = breakdown('Gender identity', GENDER_LABELS, ['woman', 'man', 'nonbinary', 'self_described', 'undisclosed'])
  const race = breakdown('Race / ethnicity', RACE_LABELS, [
    'asian',
    'black',
    'hispanic_latino',
    'mena',
    'native_american',
    'pacific_islander',
    'white',
    'undisclosed',
  ])
  const firstGen = breakdown('First-generation status', FIRST_GEN_LABELS, ['yes', 'no', 'undisclosed'])
  const school = breakdown('School', SCHOOL_LABELS, [
    'letters_science',
    'engineering',
    'arts_architecture',
    'music',
    'theater_film',
    'nursing',
  ])
  const breakdowns = [gender, race, firstGen, school]
  const bump = (b: DemographicBreakdown, round: Stage, key: string) => {
    b.by_stage[round][key] = (b.by_stage[round][key] ?? 0) + 1
  }

  const stageDemographicCounts = zeroByStage()
  for (const demo of demographics) {
    const stage = stageById.get(demo.application_id)
    if (!stage) continue
    for (const round of COHORT_STAGES) {
      if (!reached(stage, round)) continue
      stageDemographicCounts[round]++
      bump(gender, round, demo.gender || 'undisclosed')
      bump(firstGen, round, demo.first_gen || 'undisclosed')
      if (demo.school) bump(school, round, demo.school)
      // Multi-select: one count per group chosen; none chosen reads as undisclosed.
      const races = Array.isArray(demo.race_ethnicity) && demo.race_ethnicity.length > 0 ? demo.race_ethnicity : ['undisclosed']
      for (const r of races) bump(race, round, r)
    }
  }
  stageDemographicCounts.final_round = stageDemographicCounts.group_showcase
  for (const b of breakdowns) b.by_stage.final_round = { ...b.by_stage.group_showcase }

  const { application, coffee_chat, group_showcase, final_round, decision } = stageCounts
  return {
    cycleId,
    totalApplicants: applications.length,
    totalDemographicsSubmitted: demographics.length,
    responseRatePercentage: pct(demographics.length, applications.length),
    stageCounts,
    stageDemographicCounts,
    // Share of everyone who applied.
    retentionRates: {
      application: application > 0 ? 100 : 0,
      coffee_chat: pct(coffee_chat, application),
      group_showcase: pct(group_showcase, application),
      final_round: pct(final_round, application),
      decision: pct(decision, application),
    },
    // Share of the round before.
    passThroughRates: {
      application: application > 0 ? 100 : 0,
      coffee_chat: pct(coffee_chat, application),
      group_showcase: pct(group_showcase, coffee_chat),
      final_round: pct(final_round, group_showcase),
      decision: pct(decision, final_round),
    },
    breakdowns,
  }
}

/**
 * The cycle's demographic breakdown across the recruitment stages (admin only).
 */
export async function demographicBreakdown(env: Bindings, actor: Actor, cycleId: string): Promise<DemographicAnalytics> {
  requireAdmin(actor)
  const db = serviceClient(env)

  const { data: applications, error: appError } = await db
    .from('applications')
    .select('id, stage')
    .eq('cycle_id', cycleId)
  if (appError) throw new Error('Failed to load cycle applications: ' + appError.message)
  if (!applications || applications.length === 0) return computeDemographics(cycleId, [], [])

  const demographics: DemoRow[] = []
  for (const batch of chunks(applications.map((a) => a.id))) {
    const { data, error } = await db
      .from('demographics')
      .select('application_id, gender, race_ethnicity, first_gen, school')
      .in('application_id', batch)
    if (error) throw new Error('Failed to load demographic records: ' + error.message)
    demographics.push(...(data ?? []))
  }

  return computeDemographics(cycleId, applications, demographics)
}
