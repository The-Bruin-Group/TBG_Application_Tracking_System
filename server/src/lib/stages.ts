import type { Stage } from '../types'

/** How each stage reads in emails and messages. */
export const STAGE_LABELS: Record<Stage, string> = {
  application: 'Application',
  coffee_chat: 'Coffee Chat',
  group_showcase: 'Group Showcase',
  final_round: 'Final Round',
  decision: 'Decision',
}

/** The name of a cycle's round. Mirrors the client's roundLabel. */
export const roundLabel = (stage: Stage): string =>
  cohortStage(stage) === 'group_showcase' ? 'Showcase & Final Round' : STAGE_LABELS[stage]

/** The rounds a cycle runs, and the stages an application can sit at, in order. */
export const COHORT_STAGES: Stage[] = ['application', 'coffee_chat', 'group_showcase', 'decision']

/**
 * Group Showcase and Final Round are one round, so neither an application nor a
 * cycle is ever at final_round. The client's toCohortStage and SQL's cohort_stage() are
 * the same rule; client/src/__tests__/deliberation_stages.test.ts keeps them equal.
 */
export const cohortStage = (stage: Stage): Stage => (stage === 'final_round' ? 'group_showcase' : stage)

/**
 * The round whose decision is being announced at `stage`. Deciding someone in
 * the showcase moves them to 'decision', so the Decision stage announces the
 * showcase's decisions rather than any of its own.
 */
export const decisionRound = (stage: Stage): Stage => (stage === 'decision' ? 'group_showcase' : cohortStage(stage))
