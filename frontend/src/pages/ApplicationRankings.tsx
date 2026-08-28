import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  generatePairwiseAssignments,
  getPairwiseSummary,
} from '../api/pairwise'
import { listApplications } from '../api/applications'
import {
  getApplicationRankings,
  getApplicationScores,
  type ApplicationScore,
  type RankingRow,
} from '../api/scoring'
import { useCycle } from '../context/CycleContext'
import type {
  ApplicantPool,
  Application,
  GradeCohort,
  PairwiseAssignmentSummary,
  Stage,
} from '../types'
import {
  APPLICANT_POOL_LABELS,
  GRADE_COHORT_LABELS,
  deriveGradeCohort,
} from '../types'
import { toCohortStage } from '../api/deliberation'
import { useAsync } from '../components/useAsync'
import {
  Avatar,
  Button,
  Card,
  EmptyState,
  RatingStars,
  Spinner,
  StatusBadge,
} from '../components/ui'
import { CheckIcon } from '../components/icons'

type CohortFilter = GradeCohort | 'all'

/**
 * Admin ranking view across all recruitment stages.
 *
 * Provides stage-specific evaluation views:
 * - Application Review: Bradley-Terry strength scores & pairwise assignment generator.
 * - Coffee Chats: Consensus rubric scores & reviewer completion metrics.
 * - Showcase & Final Round: Combined interview scores & class size target alignment.
 *
 * Each stage view provides direct access to launch interactive Deliberation Mode.
 */
export default function ApplicationRankings() {
  const { cycle } = useCycle()
  const [searchParams, setSearchParams] = useSearchParams()

  const activeStageParam = searchParams.get('stage') as Stage | null
  const defaultStage = cycle ? toCohortStage(cycle.current_stage) : 'application'
  const currentStage: Stage = toCohortStage(activeStageParam || defaultStage)

  const { data: apps, loading: appsLoading } = useAsync<Application[]>(
    () => (cycle ? listApplications(cycle.id) : Promise.resolve([])),
    [cycle?.id],
  )

  // 1. Round 1 Pairwise Rankings
  const {
    data: rankings,
    loading: rankingsLoading,
    refetch: refetchRankings,
  } = useAsync<RankingRow[]>(
    () => (cycle ? getApplicationRankings(cycle.id) : Promise.resolve([])),
    [cycle?.id],
  )

  // 2. Multi-Stage Rubric Scores
  const {
    data: appScores,
    loading: scoresLoading,
  } = useAsync<ApplicationScore[]>(
    () => (cycle ? getApplicationScores(cycle.id) : Promise.resolve([])),
    [cycle?.id],
  )

  const [cohortFilter, setCohortFilter] = useState<CohortFilter>('all')
  const [targetCoverage, setTargetCoverage] = useState(3)
  const [generating, setGenerating] = useState(false)
  const [lastSummary, setLastSummary] = useState<PairwiseAssignmentSummary | null>(null)
  const [genError, setGenError] = useState<string | null>(null)

  const pairwisePool: ApplicantPool | 'all' =
    cohortFilter === 'freshman'
      ? 'freshman'
      : cohortFilter === 'all'
      ? 'all'
      : 'sophomore_plus'

  const {
    data: assignmentSummary,
    loading: summaryLoading,
    refetch: refetchSummary,
  } = useAsync<PairwiseAssignmentSummary>(
    () => (cycle ? getPairwiseSummary(cycle.id, pairwisePool, targetCoverage) : Promise.resolve(null as any)),
    [cycle?.id, pairwisePool, targetCoverage],
  )

  const appById = useMemo(
    () => new Map((apps ?? []).map((app) => [app.id, app])),
    [apps],
  )

  // Application Stage Pairwise Rows
  const applicationRows = useMemo(() => {
    return (rankings ?? [])
      .map((ranking) => ({
        ranking,
        app: appById.get(ranking.application_id) ?? null,
      }))
      .filter((row): row is { ranking: RankingRow; app: Application } => row.app !== null)
      .filter(({ app }) => {
        if (cohortFilter === 'all') return true
        const cohort = deriveGradeCohort(app.standing, app.grad_year)
        return cohort === cohortFilter
      })
  }, [rankings, appById, cohortFilter])

  // Coffee Chat Rows
  const coffeeChatRows = useMemo(() => {
    const stageApps = (apps ?? []).filter((a) => a.stage === 'coffee_chat' || (appScores ?? []).some((s) => s.application_id === a.id && s.stage === 'coffee_chat'))
    const scoresByApp = new Map((appScores ?? []).filter((s) => s.stage === 'coffee_chat').map((s) => [s.application_id, s]))

    return stageApps
      .filter((app) => {
        if (cohortFilter === 'all') return true
        const cohort = deriveGradeCohort(app.standing, app.grad_year)
        return cohort === cohortFilter
      })
      .map((app) => {
        const score = scoresByApp.get(app.id)
        return {
          app,
          score: score ?? null,
          mean: score?.mean_score ?? null,
        }
      })
      .sort((a, b) => {
        const aVal = a.mean ?? -1
        const bVal = b.mean ?? -1
        if (aVal !== bVal) return bVal - aVal
        return a.app.full_name.localeCompare(b.app.full_name)
      })
  }, [apps, appScores, cohortFilter])

  // Showcase & Final Round Combined Rows
  const finalRoundRows = useMemo(() => {
    const stageApps = (apps ?? []).filter((a) => a.stage === 'group_showcase' || a.stage === 'decision')
    const scoresList = (appScores ?? []).filter((s) => s.stage === 'group_showcase' || s.stage === 'final_round')

    return stageApps
      .filter((app) => {
        if (cohortFilter === 'all') return true
        const cohort = deriveGradeCohort(app.standing, app.grad_year)
        return cohort === cohortFilter
      })
      .map((app) => {
        const matchingScores = scoresList.filter((s) => s.application_id === app.id)
        const validMeans = matchingScores
          .map((s) => s.mean_score)
          .filter((m): m is number => m !== null)
        const mean = validMeans.length > 0 ? validMeans.reduce((a, b) => a + b, 0) / validMeans.length : null
        const totalReviews = matchingScores.reduce((sum, s) => sum + s.complete_reviews, 0)

        return {
          app,
          mean,
          totalReviews,
          scores: matchingScores,
        }
      })
      .sort((a, b) => {
        const aVal = a.mean ?? -1
        const bVal = b.mean ?? -1
        if (aVal !== bVal) return bVal - aVal
        return a.app.full_name.localeCompare(b.app.full_name)
      })
  }, [apps, appScores, cohortFilter])

  const loading = appsLoading || rankingsLoading || scoresLoading

  function handleTabChange(stage: Stage) {
    setSearchParams({ stage })
  }

  async function handleGenerateAssignments() {
    if (!cycle) return
    setGenerating(true)
    setGenError(null)
    try {
      const summary = await generatePairwiseAssignments({
        cycleId: cycle.id,
        pool: pairwisePool,
        targetComparisonsPerApplicant: targetCoverage,
      })
      setLastSummary(summary)
      refetchRankings()
      refetchSummary()
    } catch (err) {
      setGenError(err instanceof Error ? err.message : 'Failed to generate assignments.')
    } finally {
      setGenerating(false)
    }
  }

  return (
    <div className="space-y-6">
      {/* Header & Stage Tabs */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-bruin-900">
            Applicant Rankings
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {cycle
              ? `Generate Resume Assignments Here For (${cycle.name}).`
              : 'View Candidate Scores Here'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <select
            value={cohortFilter}
            onChange={(event) => setCohortFilter(event.target.value as CohortFilter)}
            className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-bruin-500 shadow-xs"
          >
            <option value="all">All cohorts</option>
            <option value="freshman">Freshman</option>
            <option value="sophomore">Sophomore</option>
            <option value="junior">Junior</option>
            <option value="junior_transfer">Junior Transfer</option>
            <option value="senior">Senior</option>
          </select>

          {/* Primary Deliberation Mode Entry Button */}
          <Link
            to={`/deliberation?stage=${currentStage}`}
            className="inline-flex items-center gap-2 rounded-lg bg-gold-400 px-4 py-2 text-sm font-bold text-bruin-900 shadow-sm transition hover:bg-gold-500"
          >
            ⚖️ Enter Deliberation Mode
          </Link>
        </div>
      </div>

      {/* Stage Navigation Tabs */}
      <div className="flex border border-slate-200/80 bg-white px-5 py-3 rounded-2xl shadow-sm">
        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-100 p-1 border border-slate-200/60">
          <button
            onClick={() => handleTabChange('application')}
            className={`rounded-lg px-4 py-2 text-xs font-semibold transition cursor-pointer ${
              currentStage === 'application'
                ? 'bg-bruin-800 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            1. Application Review ({applicationRows.length})
          </button>
          <button
            onClick={() => handleTabChange('coffee_chat')}
            className={`rounded-lg px-4 py-2 text-xs font-semibold transition cursor-pointer ${
              currentStage === 'coffee_chat'
                ? 'bg-bruin-800 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            2. Coffee Chats ({coffeeChatRows.length})
          </button>
          <button
            onClick={() => handleTabChange('group_showcase')}
            className={`rounded-lg px-4 py-2 text-xs font-semibold transition cursor-pointer ${
              currentStage === 'group_showcase'
                ? 'bg-bruin-800 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            3. Showcase & Final Round ({finalRoundRows.length})
          </button>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* STAGE 1: APPLICATION (RESUME) ROUND */}
      {/* ========================================================================= */}
      {currentStage === 'application' && (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-3">
            <Metric label="Ranked Applicants" value={applicationRows.length} />
            <Metric
              label="Comparisons Submitted"
              value={applicationRows.reduce((sum, row) => sum + row.ranking.comparison_count, 0) / 2}
            />
            <Metric
              label="Needs Coverage"
              value={applicationRows.filter((row) => row.ranking.comparison_count < 2).length}
            />
          </div>

          {/* Assignment Generator Panel */}
          <Card className="px-6 py-5">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Pairwise Assignment Generator
                </h2>
                <p className="mt-0.5 text-sm text-slate-500">
                  Creates balanced candidate pairs within each pool and assigns them to active members.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
                  <span>Target coverage:</span>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={targetCoverage}
                    onChange={(event) => setTargetCoverage(Math.max(1, Number(event.target.value)))}
                    className="w-16 rounded-md border border-slate-300 px-2 py-1.5 text-sm outline-none focus:border-bruin-500"
                  />
                </label>
                <Button onClick={handleGenerateAssignments} disabled={generating || !cycle}>
                  {generating ? 'Generating…' : 'Generate assignments'}
                </Button>
              </div>
            </div>

            {genError && (
              <div className="mt-4 rounded-lg border border-danger/30 bg-danger-bg p-3 text-sm text-danger-fg">
                {genError}
              </div>
            )}

            <div className="mt-5 grid gap-5 lg:grid-cols-[1fr_2fr]">
              <div className="flex flex-col justify-center rounded-lg border border-slate-200 p-4">
                {summaryLoading || !assignmentSummary ? (
                  <Spinner label="Loading graph coverage" />
                ) : (
                  <div className="grid grid-cols-3 gap-3 text-center">
                    <MiniStat label="Total pairs" value={assignmentSummary.total} />
                    <MiniStat
                      label="Components"
                      value={assignmentSummary.connected_components}
                      warn={assignmentSummary.connected_components > 1}
                    />
                    <MiniStat
                      label="Low coverage"
                      value={assignmentSummary.low_coverage_applicant_ids.length}
                      warn={assignmentSummary.low_coverage_applicant_ids.length > 0}
                    />
                  </div>
                )}

                {lastSummary && (
                  <p className="mt-3 flex items-center justify-center gap-1.5 text-sm font-medium text-success-fg">
                    <CheckIcon /> Created {lastSummary.created} new comparison
                    {lastSummary.created === 1 ? '' : 's'}.
                  </p>
                )}
                {assignmentSummary && assignmentSummary.connected_components > 1 && (
                  <p className="mt-3 text-center text-xs leading-relaxed text-warning-fg">
                    Pair graph is fragmented ({assignmentSummary.connected_components} separate components). Generate more assignments to unify rankings across the pool.
                  </p>
                )}
              </div>

              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-[0.05em] text-slate-500">
                    <tr>
                      <th className="px-3 py-2">Reviewer</th>
                      <th className="px-3 py-2 text-right">Assigned</th>
                      <th className="px-3 py-2 text-right">Open</th>
                      <th className="px-3 py-2 text-right">Submitted</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(!assignmentSummary?.reviewer_load || assignmentSummary.reviewer_load.length === 0) ? (
                      <tr>
                        <td colSpan={4} className="px-3 py-4 text-center text-sm text-slate-400">
                          No active reviewers found.
                        </td>
                      </tr>
                    ) : (
                      assignmentSummary.reviewer_load.map((row) => (
                        <tr key={row.reviewer.id}>
                          <td className="px-3 py-2 font-medium text-slate-800">
                            {row.reviewer.full_name}
                          </td>
                          <td className="px-3 py-2 text-right tabular text-slate-600">
                            {row.assigned}
                          </td>
                          <td className="px-3 py-2 text-right tabular text-slate-600">
                            {row.open}
                          </td>
                          <td className="px-3 py-2 text-right tabular text-emerald-600">
                            {row.submitted}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </Card>

          {/* Rankings Table */}
          <Card>
            <div className="border-b border-slate-200 px-6 py-4 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Ranked Application Pool
                </h2>
                <p className="text-xs text-slate-500">
                  Bradley-Terry continuous strength estimate calculated server-side in Postgres.
                </p>
              </div>
              <Link
                to="/deliberation?stage=application"
                className="text-xs font-semibold text-bruin-600 hover:text-bruin-800 underline"
              >
                Open in Deliberation Room &rarr;
              </Link>
            </div>

            {loading ? (
              <Spinner label="Loading rankings" />
            ) : applicationRows.length === 0 ? (
              <EmptyState
                title="No ranked candidates yet"
                hint="Submitted pairwise comparisons from the Compare screen will automatically populate this table."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-[0.05em] text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5">Rank</th>
                      <th className="px-4 py-2.5">Applicant</th>
                      <th className="px-4 py-2.5">Cohort</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5 text-right">BT Score</th>
                      <th className="px-4 py-2.5 text-right">W-L</th>
                      <th className="px-4 py-2.5 text-right">Coverage</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {applicationRows.map(({ ranking, app }) => (
                      <tr key={ranking.application_id} className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <span className="inline-flex h-7 min-w-7 items-center justify-center rounded-full bg-slate-100 px-2 tabular text-sm font-semibold text-slate-700">
                            {ranking.rank}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            <Avatar name={app.full_name} size="sm" headshotUrl={app.headshot_url} />
                            <div>
                              <div className="font-semibold text-slate-800">
                                {app.full_name}
                              </div>
                              <div className="text-xs text-slate-500">
                                &rsquo;{String(app.grad_year).slice(2)} · {app.major}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          {GRADE_COHORT_LABELS[deriveGradeCohort(app.standing, app.grad_year)]}
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge status={app.status} />
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="tabular text-sm font-semibold text-slate-900">
                            {(ranking.score * 100).toFixed(1)}
                          </div>
                          <div className="text-[11px] text-slate-400">BT strength</div>
                        </td>
                        <td className="px-4 py-3 text-right tabular text-slate-600">
                          {ranking.wins}-{ranking.losses}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <CoverageBadge
                            count={ranking.comparison_count}
                            uncertainty={ranking.uncertainty}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* ========================================================================= */}
      {/* STAGE 2: COFFEE CHATS ROUND */}
      {/* ========================================================================= */}
      {currentStage === 'coffee_chat' && (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-3">
            <Metric label="Candidates in Round" value={coffeeChatRows.length} />
            <Metric
              label="Scored by Reviewers"
              value={coffeeChatRows.filter((r) => r.mean !== null).length}
            />
            <Metric
              label="Undecided"
              value={coffeeChatRows.filter((r) => r.app.status === 'in_progress').length}
            />
          </div>

          <Card>
            <div className="border-b border-slate-200 px-6 py-4 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Coffee Chat Candidate Consensus
                </h2>
                <p className="text-xs text-slate-500">
                  Ranked by overall mean rubric score submitted by club interviewers.
                </p>
              </div>
              <Link
                to="/deliberation?stage=coffee_chat"
                className="text-xs font-semibold text-bruin-600 hover:text-bruin-800 underline"
              >
                Open in Deliberation Room &rarr;
              </Link>
            </div>

            {loading ? (
              <Spinner label="Loading coffee chat scores" />
            ) : coffeeChatRows.length === 0 ? (
              <EmptyState
                title="No coffee chat candidates yet"
                hint="Advance candidates from Application Review to populate this round."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-[0.05em] text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5">Rank</th>
                      <th className="px-4 py-2.5">Applicant</th>
                      <th className="px-4 py-2.5">Pool</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5 text-right">Consensus Score</th>
                      <th className="px-4 py-2.5 text-right">Reviews</th>
                      <th className="px-4 py-2.5 text-right">Score Range</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {coffeeChatRows.map(({ app, score, mean }, idx) => (
                      <tr key={app.id} className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <span className="inline-flex h-7 min-w-7 items-center justify-center rounded-full bg-slate-100 px-2 tabular text-sm font-semibold text-slate-700">
                            {idx + 1}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            <Avatar name={app.full_name} size="sm" headshotUrl={app.headshot_url} />
                            <div>
                              <div className="font-semibold text-slate-800">
                                {app.full_name}
                              </div>
                              <div className="text-xs text-slate-500">
                                &rsquo;{String(app.grad_year).slice(2)} · {app.major}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          {app.pool ? APPLICANT_POOL_LABELS[app.pool] : '—'}
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge status={app.status} />
                        </td>
                        <td className="px-4 py-3 text-right">
                          {mean !== null ? (
                            <div>
                              <div className="tabular text-sm font-bold text-emerald-600">
                                {mean.toFixed(2)}
                              </div>
                              <RatingStars value={mean} />
                            </div>
                          ) : (
                            <span className="text-xs text-slate-400">Not scored</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right tabular text-slate-600">
                          {score?.complete_reviews ?? 0}
                        </td>
                        <td className="px-4 py-3 text-right tabular text-xs text-slate-500">
                          {score && score.low_score !== null && score.high_score !== null
                            ? `${score.low_score.toFixed(1)} – ${score.high_score.toFixed(1)}`
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* ========================================================================= */}
      {/* STAGE 3: SHOWCASE & FINAL ROUND */}
      {/* ========================================================================= */}
      {currentStage === 'group_showcase' && (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-4">
            <Metric label="Finalists" value={finalRoundRows.length} />
            <Metric
              label="Selected / Accepted"
              value={finalRoundRows.filter((r) => r.app.status === 'accepted').length}
            />
            <Metric
              label="Target Class Size"
              value={cycle?.target_class_size ?? 12}
            />
            <Metric
              label="Remaining Undecided"
              value={finalRoundRows.filter((r) => r.app.status === 'in_progress').length}
            />
          </div>

          <Card>
            <div className="border-b border-slate-200 px-6 py-4 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Combined Final Round & Showcase Leaderboard
                </h2>
                <p className="text-xs text-slate-500">
                  Aggregated average across Group Showcase case interviews and Final Round evaluations.
                </p>
              </div>
              <Link
                to="/deliberation?stage=group_showcase"
                className="text-xs font-semibold text-bruin-600 hover:text-bruin-800 underline"
              >
                Open in Deliberation Room &rarr;
              </Link>
            </div>

            {loading ? (
              <Spinner label="Loading final round scores" />
            ) : finalRoundRows.length === 0 ? (
              <EmptyState
                title="No finalists in this cohort yet"
                hint="Advance candidates from Coffee Chats to begin Final Round & Group Showcase evaluation."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-[0.05em] text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5">Rank</th>
                      <th className="px-4 py-2.5">Applicant</th>
                      <th className="px-4 py-2.5">Pool</th>
                      <th className="px-4 py-2.5">Decision</th>
                      <th className="px-4 py-2.5 text-right">Combined Mean</th>
                      <th className="px-4 py-2.5 text-right">Total Reviews</th>
                      <th className="px-4 py-2.5 text-right">Class Cutoff</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {finalRoundRows.map(({ app, mean, totalReviews }, idx) => {
                      const withinTarget = idx < (cycle?.target_class_size ?? 12)
                      return (
                        <tr key={app.id} className="hover:bg-slate-50">
                          <td className="px-4 py-3">
                            <span className="inline-flex h-7 min-w-7 items-center justify-center rounded-full bg-slate-100 px-2 tabular text-sm font-semibold text-slate-700">
                              {idx + 1}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              <Avatar name={app.full_name} size="sm" headshotUrl={app.headshot_url} />
                              <div>
                                <div className="font-semibold text-slate-800">
                                  {app.full_name}
                                </div>
                                <div className="text-xs text-slate-500">
                                  &rsquo;{String(app.grad_year).slice(2)} · {app.major}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-slate-600">
                            {app.pool ? APPLICANT_POOL_LABELS[app.pool] : '—'}
                          </td>
                          <td className="px-4 py-3">
                            <StatusBadge status={app.status} />
                          </td>
                          <td className="px-4 py-3 text-right">
                            {mean !== null ? (
                              <div>
                                <div className="tabular text-sm font-bold text-emerald-600">
                                  {mean.toFixed(2)}
                                </div>
                                <RatingStars value={mean} />
                              </div>
                            ) : (
                              <span className="text-xs text-slate-400">Not scored</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right tabular text-slate-600">
                            {totalReviews}
                          </td>
                          <td className="px-4 py-3 text-right">
                            {withinTarget ? (
                              <span className="inline-flex items-center rounded-full bg-success-bg px-2.5 py-0.5 text-xs font-semibold text-success-fg">
                                Top {cycle?.target_class_size ?? 12}
                              </span>
                            ) : (
                              <span className="text-xs text-slate-400">Below target</span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  )
}

function MiniStat({
  label,
  value,
  warn = false,
}: {
  label: string
  value: number
  warn?: boolean
}) {
  return (
    <div>
      <div className={`tabular text-2xl font-semibold ${warn ? 'text-warning-fg' : 'text-slate-900'}`}>
        {value}
      </div>
      <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
        {label}
      </div>
    </div>
  )
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <Card className="px-5 py-4">
      <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
        {label}
      </div>
      <div className="mt-1 tabular text-3xl font-semibold text-slate-900">
        {Number.isInteger(value) ? value : value.toFixed(0)}
      </div>
    </Card>
  )
}

function CoverageBadge({
  count,
  uncertainty,
}: {
  count: number
  uncertainty: number
}) {
  const lowCoverage = count < 2
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${
        lowCoverage
          ? 'border-warning/30 bg-warning-bg text-warning-fg'
          : 'border-success/30 bg-success-bg text-success-fg'
      }`}
      title={`Uncertainty: ±${uncertainty.toFixed(2)}`}
    >
      <span className="tabular">{count}</span> comparison{count === 1 ? '' : 's'}
    </span>
  )
}
