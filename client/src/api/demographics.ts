import { apiGet } from '../lib/api'
import type {
  DemographicBreakdown,
  Stage,
} from '../types'
import {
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
 * The cycle's demographic breakdown by round (admin only). Built in the Worker,
 * so the browser only ever receives counts — never an applicant's answers.
 */
export async function getDemographicBreakdown(cycleId: string): Promise<DemographicAnalytics> {
  if (!cycleId) return buildEmptyAnalytics('')
  return apiGet<DemographicAnalytics>(`/api/reports/demographics?cycle_id=${encodeURIComponent(cycleId)}`)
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

