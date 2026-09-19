import { toCohortStage, type DeliberationCandidate } from '../api/deliberation'
import type { DecisionExportGroup } from '../components/ExportDecisionsMenu'
import { COHORT_STAGES, type Stage } from '../types'
import { downloadCsv, toCsv } from './csv'

/**
 * The three decision buckets a round's roster splits into. Both the Email page
 * and the Deliberation page partition the same way, so the rule lives here
 * rather than being restated on each screen.
 */
export interface DecisionGroups {
  advancing: DeliberationCandidate[]
  rejected: DeliberationCandidate[]
  undecided: DeliberationCandidate[]
}

/**
 * Splits a stage roster by decision.
 *
 * The roster for a cohort round holds every candidate who *reached* that round
 * — their own stage may be the round itself or any later one (see
 * get_stage_deliberation_data) — so "advancing" has to mean "their stage sits
 * strictly later in the cohort order", compared by position. An earlier
 * `stage !== currentStage` inequality looked equivalent but was not: callers
 * may pass a cycle's raw stage, and `final_round` shares the `group_showcase`
 * cohort gate, so no candidate ever equalled it and everyone read as advancing.
 * Both sides are normalised through toCohortStage for that reason.
 */
export function partitionByDecision(
  candidates: DeliberationCandidate[],
  stage: Stage,
): DecisionGroups {
  const groups: DecisionGroups = { advancing: [], rejected: [], undecided: [] }
  const roundIndex = COHORT_STAGES.indexOf(toCohortStage(stage))

  for (const candidate of candidates) {
    const app = candidate.application

    // Withdrawals are already filtered out server-side; they are nobody's
    // decision, so they are skipped rather than counted as undecided.
    if (app.status === 'withdrawn') continue

    if (app.status === 'rejected') {
      groups.rejected.push(candidate)
      continue
    }

    // -1 for an unrecognised stage never counts as "past", so an unexpected
    // value falls through to undecided rather than silently advancing.
    const movedPastRound = COHORT_STAGES.indexOf(toCohortStage(app.stage)) > roundIndex

    if (app.status === 'accepted' || app.status === 'advanced' || movedPastRound) {
      groups.advancing.push(candidate)
    } else {
      groups.undecided.push(candidate)
    }
  }

  return groups
}

const CSV_COLUMNS = [
  'Name',
  'Email',
  'Class',
  'Major',
  'Mean Score',
  'Low Score',
  'High Score',
  'Reviews',
]

/**
 * Two decimals, or an empty cell when a candidate has no reviews yet. Blank
 * beats a placeholder here: Excel reads it as an empty numeric cell, so the
 * column still sorts and averages correctly instead of turning into text.
 */
function formatScore(score: number | null): string {
  return score === null || !Number.isFinite(score) ? '' : score.toFixed(2)
}

/**
 * Header row plus one row per candidate for a decision-group CSV, sorted by
 * name. One schema serves every screen that exports decisions, so a CSV means
 * the same thing wherever it was downloaded from.
 */
export function buildDecisionCsvRows(candidates: DeliberationCandidate[]): string[][] {
  const rows = [...candidates]
    .sort((a, b) => a.application.full_name.localeCompare(b.application.full_name))
    .map((candidate) => {
      const app = candidate.application
      return [
        app.full_name,
        app.email,
        app.grad_year ? `Class of ${app.grad_year}` : '',
        app.majors ?? app.major ?? '',
        formatScore(candidate.meanScore),
        formatScore(candidate.lowScore),
        formatScore(candidate.highScore),
        String(candidate.reviewsCount ?? 0),
      ]
    })

  return [CSV_COLUMNS, ...rows]
}

/** Slug-safe piece of a cycle name for use in a download filename. */
function cycleSlug(cycleName: string | undefined): string {
  return cycleName?.trim().replace(/\s+/g, '-').toLowerCase() || 'cycle'
}

/**
 * Hands the browser one CSV for a decision group. The filename carries the
 * group, cycle and round so several exports don't collide in ~/Downloads.
 */
export function exportDecisionCsv(
  group: DecisionExportGroup,
  groups: DecisionGroups,
  cycleName: string | undefined,
  stage: Stage,
): void {
  const list =
    group === 'advancing'
      ? groups.advancing
      : group === 'rejected'
        ? groups.rejected
        : groups.undecided

  downloadCsv(
    `tbg-${group}-${cycleSlug(cycleName)}-${stage}.csv`,
    toCsv(buildDecisionCsvRows(list)),
  )
}
