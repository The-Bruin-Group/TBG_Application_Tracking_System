import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  generatePairwiseAssignments,
  getAssignedComparisonCounts,
  getPairwiseSummary,
  getPoolComparisonCount,
  previewPairwiseAssignments,
  prunePairwiseAssignments,
  reassignReviewerQueue,
  rebalancePairwiseAssignments,
} from '../api/pairwise'
import { listTeam, type TeamRow } from '../api/team'
import type { PairwisePlanResult } from '../lib/pairwiseMatching'
import { PreFlightPreviewModal } from '../components/pairwise/PreFlightPreviewModal'
import { ActiveReviewerModal } from '../components/pairwise/ActiveReviewerModal'
import { listApplications } from '../api/applications'
import {
  getApplicationRankings,
  getApplicationScores,
  type ApplicationScore,
  type RankingRow,
} from '../api/scoring'
import { useCycle } from '../context/CycleContext'
import type {
  Application,
  GradeCohort,
  PairwiseAssignmentSummary,
  Stage,
} from '../types'
import {
  APPLICANT_POOL_LABELS,
  GRADE_COHORT_LABELS,
} from '../types'
import { toCohortStage } from '../api/deliberation'
import { useAsync } from '../components/useAsync'
import {
  Avatar,
  Button,
  Card,
  EmptyState,
  ProgressBar,
  RatingStars,
  Spinner,
  StatusBadge,
} from '../components/ui'
import { CheckIcon, ClockIcon, UsersIcon, XIcon } from '../components/icons'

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
  const isApplicationReview = currentStage === 'application'

  const { data: apps, loading: appsLoading } = useAsync<Application[]>(
    () => (cycle ? listApplications(cycle.id) : Promise.resolve([])),
    [cycle?.id],
  )

  // The cohort dropdown only filters the ranked-pool table below; generation,
  // rebalance, and the coverage summary all operate across every cohort.
  const [cohortFilter, setCohortFilter] = useState<CohortFilter>('all')

  // 1. Round 1 Pairwise Rankings. Fetched across ALL pools: the table filters by
  // cohort and renders one leaderboard ranked by BT score (see applicationRows),
  // so it must not be scoped to a single pool. A candidate's stored `pool` is
  // derived from standing while their displayed cohort is derived from grad year,
  // and the two can disagree (e.g. a freshman-cohort applicant stored in the
  // sophomore_plus pool) — scoping the fetch would hide those rows.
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

  // 3. Assigned comparisons per candidate (how many each one currently gets,
  // judged or not). Distinct from the ranking's submitted-only comparison_count.
  const {
    data: assignedCounts,
    refetch: refetchAssigned,
  } = useAsync<Map<string, number>>(
    () => (cycle ? getAssignedComparisonCounts(cycle.id, 'all') : Promise.resolve(new Map())),
    [cycle?.id],
  )

  // 4. Total comparisons generated across all cohorts.
  const {
    data: poolComparisonCount,
    refetch: refetchPoolComparisonCount,
  } = useAsync<number>(
    () => (cycle ? getPoolComparisonCount(cycle.id, 'all') : Promise.resolve(0)),
    [cycle?.id],
  )

  const [targetCoverage, setTargetCoverage] = useState(3)
  const [mode, setMode] = useState<'full' | 'top_up'>('full')
  const [generating, setGenerating] = useState(false)
  const [rebalancing, setRebalancing] = useState(false)
  const [pruning, setPruning] = useState(false)
  const [lastSummary, setLastSummary] = useState<PairwiseAssignmentSummary | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionSuccess, setActionSuccess] = useState<string | null>(null)

  // Team reviewers & active reviewer selection
  const { data: teamMembers } = useAsync<TeamRow[]>(
    () => listTeam(cycle?.id ?? null, 'application'),
    [cycle?.id],
  )
  const [activeReviewerIds, setActiveReviewerIds] = useState<string[] | null>(null)
  const [reviewerModalOpen, setReviewerModalOpen] = useState(false)

  const activeMembers = useMemo(() => {
    return teamMembers ?? []
  }, [teamMembers])

  const effectiveActiveReviewerIds = useMemo(() => {
    if (activeReviewerIds !== null) return activeReviewerIds
    return activeMembers.map((m) => m.user.id)
  }, [activeReviewerIds, activeMembers])

  // Pre-flight preview modal
  const [previewModalOpen, setPreviewModalOpen] = useState(false)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewResult, setPreviewResult] = useState<PairwisePlanResult | null>(null)

  // Invalidate stale pre-flight preview result whenever generation parameters change
  useEffect(() => {
    setPreviewResult(null)
  }, [targetCoverage, mode, activeReviewerIds])

  const {
    data: assignmentSummary,
    loading: summaryLoading,
    refetch: refetchSummary,
  } = useAsync<PairwiseAssignmentSummary>(
    () => (cycle ? getPairwiseSummary(cycle.id, 'all', targetCoverage) : Promise.resolve(null as any)),
    [cycle?.id, targetCoverage],
  )

  const appById = useMemo(
    () => new Map((apps ?? []).map((app) => [app.id, app])),
    [apps],
  )

  // Every ranked application-stage candidate (all cohorts) — drives the coverage
  // metrics, which describe the flat, all-cohort generator.
  const rankedRows = useMemo(() => {
    return (rankings ?? [])
      .map((ranking) => ({
        ranking,
        app: appById.get(ranking.application_id) ?? null,
      }))
      .filter((row): row is { ranking: RankingRow; app: Application } => row.app !== null)
  }, [rankings, appById])

  // Application Stage Pairwise Rows — the ranked-pool table, filtered by cohort.
  const applicationRows = useMemo(() => {
    return rankedRows
      .filter(({ app }) => {
        if (cohortFilter === 'all') return true
        const cohort = app.cohort as GradeCohort
        return cohort === cohortFilter
      })
      // The RPC ranks per pool, so its `rank` restarts at 1 for each pool and
      // collides on the combined "All cohorts" view. Present one continuous
      // leaderboard sorted by BT score (matching the RPC's own tiebreaks:
      // score, then comparisons, then id); the row's position is the shown rank.
      .sort((a, b) => {
        if (b.ranking.score !== a.ranking.score) return b.ranking.score - a.ranking.score
        if (b.ranking.comparison_count !== a.ranking.comparison_count) {
          return b.ranking.comparison_count - a.ranking.comparison_count
        }
        return a.ranking.application_id < b.ranking.application_id ? -1 : 1
      })
  }, [rankedRows, cohortFilter])

  // Coffee Chat Rows
  const coffeeChatRows = useMemo(() => {
    const stageApps = (apps ?? []).filter((a) => a.stage === 'coffee_chat' || (appScores ?? []).some((s) => s.application_id === a.id && s.stage === 'coffee_chat'))
    const scoresByApp = new Map((appScores ?? []).filter((s) => s.stage === 'coffee_chat').map((s) => [s.application_id, s]))

    return stageApps
      .filter((app) => {
        if (cohortFilter === 'all') return true
        const cohort = app.cohort as GradeCohort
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
        const cohort = app.cohort as GradeCohort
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
    if (effectiveActiveReviewerIds.length === 0) {
      setActionError('No active reviewers selected. Please select at least one reviewer.')
      return
    }
    setGenerating(true)
    setActionError(null)
    setActionSuccess(null)
    try {
      // Flat generation: one target applied equally to every cohort at once.
      const summary = await generatePairwiseAssignments({
        cycleId: cycle.id,
        pool: 'all',
        targetComparisonsPerApplicant: targetCoverage,
        activeReviewerIds: activeReviewerIds ?? undefined,
        mode,
      })
      setLastSummary(summary)
      setActionSuccess(`Successfully created ${summary.created} new comparison${summary.created === 1 ? '' : 's'}.`)
      refetchRankings()
      refetchSummary()
      refetchAssigned()
      refetchPoolComparisonCount()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to generate assignments.')
    } finally {
      setGenerating(false)
    }
  }

  async function handlePreview() {
    if (!cycle) return
    if (effectiveActiveReviewerIds.length === 0) {
      setActionError('No active reviewers selected. Please select at least one reviewer.')
      return
    }
    setPreviewLoading(true)
    setActionError(null)
    try {
      const plan = await previewPairwiseAssignments({
        cycleId: cycle.id,
        pool: 'all',
        targetComparisonsPerApplicant: targetCoverage,
        activeReviewerIds: activeReviewerIds ?? undefined,
        mode,
      })
      setPreviewResult(plan)
      setPreviewModalOpen(true)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to generate preview plan.')
    } finally {
      setPreviewLoading(false)
    }
  }

  async function handleConfirmGenerate() {
    setPreviewModalOpen(false)
    await handleGenerateAssignments()
  }

  async function handlePrune() {
    if (!cycle) return
    if (
      !window.confirm(
        `Prune unsubmitted comparisons exceeding ${targetCoverage} per candidate? Submitted evaluations will never be deleted.`,
      )
    ) {
      return
    }
    setPruning(true)
    setActionError(null)
    setActionSuccess(null)
    try {
      const res = await prunePairwiseAssignments({
        cycleId: cycle.id,
        targetCoverage,
      })
      setActionSuccess(`Pruned ${res.pruned} surplus unsubmitted comparison${res.pruned === 1 ? '' : 's'}.`)
      refetchRankings()
      refetchSummary()
      refetchAssigned()
      refetchPoolComparisonCount()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to prune surplus assignments.')
    } finally {
      setPruning(false)
    }
  }

  async function handleOffloadReviewer(reviewerId: string, reviewerName: string) {
    if (!cycle) return
    const targetReviewerIds = effectiveActiveReviewerIds.filter((id) => id !== reviewerId)
    if (targetReviewerIds.length === 0) {
      setActionError('No other active reviewers available to receive reassigned comparisons.')
      return
    }
    if (
      !window.confirm(
        `Reassign all unsubmitted comparisons from ${reviewerName} to other active reviewers? Submitted judgments will remain untouched.`,
      )
    ) {
      return
    }
    try {
      const res = await reassignReviewerQueue({
        cycleId: cycle.id,
        fromReviewerId: reviewerId,
        targetReviewerIds,
      })
      setActionSuccess(`Reassigned ${res.moved} open comparison${res.moved === 1 ? '' : 's'} from ${reviewerName}.`)
      refetchRankings()
      refetchSummary()
      refetchAssigned()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : `Failed to offload reviewer ${reviewerName}.`)
    }
  }

  async function handleRebalance() {
    if (!cycle) return
    setRebalancing(true)
    setActionError(null)
    setActionSuccess(null)
    try {
      // Rebalances every cohort's open comparisons evenly across all members.
      const summary = await rebalancePairwiseAssignments({
        cycleId: cycle.id,
        targetComparisonsPerApplicant: targetCoverage,
      })
      setLastSummary(summary)
      setActionSuccess(`Rebalanced ${summary.moved ?? 0} assignment${(summary.moved ?? 0) === 1 ? '' : 's'} across reviewers.`)
      refetchRankings()
      refetchSummary()
      refetchAssigned()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to rebalance reviewer load.')
    } finally {
      setRebalancing(false)
    }
  }

  // Cohort filter — lives in each ranked-table header (its "topbar"), not the page header.
  const cohortSelect = (
    <select
      value={cohortFilter}
      onChange={(event) => setCohortFilter(event.target.value as CohortFilter)}
      className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs outline-none focus:border-bruin-500 shadow-xs"
    >
      <option value="all">All cohorts</option>
      <option value="freshman">Freshman</option>
      <option value="sophomore">Sophomore</option>
      <option value="junior">Junior</option>
      <option value="junior_transfer">Junior Transfer</option>
      <option value="senior">Senior</option>
    </select>
  )

  return (
    <div className="space-y-6">
      {/* Header & Stage Tabs */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-bruin-900">
            {isApplicationReview ? 'Pairwise Generator' : 'Applicant Rankings'}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {isApplicationReview
              ? cycle
                ? `Generate Resume Assignments Here For (${cycle.name}).`
                : 'Generate Resume Assignments Here'
              : cycle
                ? `View Candidate Scores and Rankings Here For (${cycle.name}).`
                : 'View Candidate Scores Here'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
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
            1. Application Review ({rankedRows.length})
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
            <Metric label="Ranked Applicants" value={rankedRows.length} />
            <Metric
              label="Comparisons Submitted"
              value={rankedRows.reduce((sum, row) => sum + row.ranking.comparison_count, 0) / 2}
            />
            <Metric
              label="Needs Coverage"
              value={
                rankedRows.filter(
                  (row) => (assignedCounts?.get(row.ranking.application_id) ?? 0) < targetCoverage,
                ).length
              }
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
                  Hands out name-blind “which is stronger?” comparisons until the pool links
                  into a single ranking.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
                  <span>Comparisons per candidate:</span>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={targetCoverage}
                    onChange={(event) => {
                      setTargetCoverage(Math.max(1, Number(event.target.value)))
                      setPreviewResult(null)
                    }}
                    className="w-16 rounded-md border border-slate-300 px-2 py-1.5 text-sm outline-none focus:border-bruin-500"
                  />
                </label>
                <div className="flex items-center gap-2 text-sm font-medium text-slate-700">
                  <span>Mode:</span>
                  <select
                    value={mode}
                    onChange={(e) => {
                      setMode(e.target.value as 'full' | 'top_up')
                      setPreviewResult(null)
                    }}
                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm outline-none focus:border-bruin-500 shadow-2xs"
                  >
                    <option value="full">Full Pool Plan</option>
                    <option value="top_up">Top-up Low Coverage Only</option>
                  </select>
                </div>
                <button
                  type="button"
                  onClick={() => setReviewerModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition shadow-2xs cursor-pointer"
                >
                  <UsersIcon className="h-3.5 w-3.5 text-slate-500" />
                  <span>Reviewers ({effectiveActiveReviewerIds.length}/{activeMembers.length})</span>
                </button>
                <Button
                  variant="secondary"
                  onClick={handlePreview}
                  disabled={previewLoading || generating || !cycle || effectiveActiveReviewerIds.length === 0}
                >
                  {previewLoading ? 'Analyzing…' : 'Preview Plan'}
                </Button>
                <Button
                  onClick={handleGenerateAssignments}
                  disabled={generating || !cycle || effectiveActiveReviewerIds.length === 0}
                >
                  {generating ? 'Generating…' : 'Generate assignments'}
                </Button>
                <Button
                  variant="secondary"
                  onClick={handlePrune}
                  disabled={pruning || generating || !cycle}
                  title="Prune surplus unsubmitted comparisons exceeding target coverage"
                >
                  {pruning ? 'Pruning…' : 'Prune surplus'}
                </Button>
                <Button
                  variant="secondary"
                  onClick={handleRebalance}
                  disabled={rebalancing || generating || !cycle}
                >
                  {rebalancing ? 'Rebalancing…' : 'Rebalance load'}
                </Button>
              </div>
            </div>

            <p className="mt-3 text-right text-xs text-slate-500">
              <span className="tabular font-semibold text-slate-700">{poolComparisonCount ?? 0}</span>{' '}
              comparison{(poolComparisonCount ?? 0) === 1 ? '' : 's'} generated across all cohorts
            </p>

            {actionSuccess && (
              <div className="mt-4 flex items-center justify-between rounded-lg border border-success/30 bg-success-bg p-3 text-sm text-success-fg">
                <div className="flex items-center gap-2">
                  <span className="shrink-0"><CheckIcon /></span>
                  <span>{actionSuccess}</span>
                </div>
                <button
                  onClick={() => setActionSuccess(null)}
                  className="text-xs font-semibold underline opacity-80 hover:opacity-100 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            )}

            {actionError && (
              <div className="mt-4 flex items-start justify-between gap-2.5 rounded-lg border border-danger/30 bg-danger-bg p-3 text-sm text-danger-fg">
                <div className="flex items-start gap-2.5">
                  <span className="mt-0.5 shrink-0">
                    <XIcon />
                  </span>
                  <div>
                    <span className="font-semibold">Operation failed.</span>{' '}
                    {actionError}
                  </div>
                </div>
                <button
                  onClick={() => setActionError(null)}
                  className="text-xs font-semibold underline opacity-80 hover:opacity-100 cursor-pointer shrink-0"
                >
                  Dismiss
                </button>
              </div>
            )}

            <div className="mt-5">
              {summaryLoading || !assignmentSummary ? (
                <Spinner label="Loading coverage" />
              ) : (
                <PairwiseCoverageSummary
                  summary={assignmentSummary}
                  lastSummary={lastSummary}
                  onOffloadReviewer={handleOffloadReviewer}
                />
              )}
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
              <div className="flex items-center gap-3">
                {cohortSelect}
                <Link
                  to="/deliberation?stage=application"
                  className="text-xs font-semibold text-bruin-600 hover:text-bruin-800 underline"
                >
                  Open in Deliberation Room &rarr;
                </Link>
              </div>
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
                    {applicationRows.map(({ ranking, app }, index) => (
                      <tr key={ranking.application_id} className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <span className="inline-flex h-7 min-w-7 items-center justify-center rounded-full bg-slate-100 px-2 tabular text-sm font-semibold text-slate-700">
                            {index + 1}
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
                          {GRADE_COHORT_LABELS[app.cohort as GradeCohort]}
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
                            assigned={assignedCounts?.get(ranking.application_id) ?? 0}
                            judged={ranking.comparison_count}
                            target={targetCoverage}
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
              <div className="flex items-center gap-3">
                {cohortSelect}
                <Link
                  to="/deliberation?stage=coffee_chat"
                  className="text-xs font-semibold text-bruin-600 hover:text-bruin-800 underline"
                >
                  Open in Deliberation Room &rarr;
                </Link>
              </div>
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
              <div className="flex items-center gap-3">
                {cohortSelect}
                <Link
                  to="/deliberation?stage=group_showcase"
                  className="text-xs font-semibold text-bruin-600 hover:text-bruin-800 underline"
                >
                  Open in Deliberation Room &rarr;
                </Link>
              </div>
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

      {/* Pre-Flight Preview Modal */}
      <PreFlightPreviewModal
        isOpen={previewModalOpen}
        onClose={() => setPreviewModalOpen(false)}
        onConfirm={handleConfirmGenerate}
        previewResult={previewResult}
        targetCoverage={targetCoverage}
        mode={mode}
        generating={generating}
        teamMembers={teamMembers ?? null}
      />

      {/* Active Reviewer Selection Modal */}
      <ActiveReviewerModal
        isOpen={reviewerModalOpen}
        onClose={() => setReviewerModalOpen(false)}
        onSave={(ids) => {
          setActiveReviewerIds(ids)
          setPreviewResult(null)
        }}
        activeMembers={activeMembers}
        selectedReviewerIds={activeReviewerIds}
      />
    </div>
  )
}

/**
 * Reads the pairwise coverage summary and says, in plain language, whether the
 * pool can be ranked yet and what to do about it — leading with a verdict, then
 * two progress meters (coverage and connectivity) and per-reviewer progress,
 * rather than raw graph-theory counts.
 */
function PairwiseCoverageSummary({
  summary,
  lastSummary,
  onOffloadReviewer,
}: {
  summary: PairwiseAssignmentSummary
  lastSummary: PairwiseAssignmentSummary | null
  onOffloadReviewer?: (reviewerId: string, reviewerName: string) => Promise<void> | void
}) {
  const total = summary.total_applicants
  const under = summary.low_coverage_applicant_ids.length
  const covered = Math.max(0, total - under)
  const groups = summary.connected_components
  const target = summary.target_comparisons_per_applicant
  const ready = total > 0 && groups <= 1 && under === 0

  const assigned = summary.total
  const judged = summary.submitted
  const judgedPct = assigned > 0 ? Math.round((judged / assigned) * 100) : 0

  return (
    <div className="space-y-5">
      {/* Verdict — the one-line answer */}
      <div
        className={`rounded-xl border p-4 ${
          ready ? 'border-success/30 bg-success-bg' : 'border-warning/30 bg-warning-bg'
        }`}
      >
        <div
          className={`flex items-center gap-2 text-sm font-semibold ${
            ready ? 'text-success-fg' : 'text-warning-fg'
          }`}
        >
          {ready ? <CheckIcon /> : <ClockIcon />}
          {ready ? 'Ready to rank' : 'Not ready to rank yet'}
        </div>
        <p
          className={`mt-1 text-xs leading-relaxed ${
            ready ? 'text-success-fg' : 'text-warning-fg'
          }`}
        >
          {ready ? (
            'Every candidate has enough comparisons and the whole pool is connected into one ranking.'
          ) : (
            <>
              {groups > 1 && (
                <>
                  The pool is in <strong>{groups} separate groups</strong> that can’t be ranked
                  against each other
                  {under > 0 ? ', and ' : '. '}
                </>
              )}
              {under > 0 && (
                <>
                  <strong>
                    {under} candidate{under === 1 ? '' : 's'}
                  </strong>{' '}
                  still {under === 1 ? 'needs' : 'need'} more comparisons.{' '}
                </>
              )}
              Generate more assignments to close the gap.
            </>
          )}
        </p>
        {lastSummary && lastSummary.moved !== undefined ? (
          <p className="mt-2 flex items-center gap-1.5 text-xs font-medium text-success-fg">
            <CheckIcon /> Rebalanced {lastSummary.moved} reviewer assignment
            {lastSummary.moved === 1 ? '' : 's'} just now.
          </p>
        ) : (
          lastSummary && (
            <p className="mt-2 flex items-center gap-1.5 text-xs font-medium text-success-fg">
              <CheckIcon /> Created {lastSummary.created} new comparison
              {lastSummary.created === 1 ? '' : 's'} just now.
            </p>
          )
        )}
      </div>

      {/* Two progress meters, each against its goal */}
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <div className="mb-1.5 flex items-baseline justify-between text-xs">
            <span className="font-semibold text-slate-700">Enough comparisons</span>
            <span className="tabular text-slate-500">
              {covered} / {total} candidates
            </span>
          </div>
          <ProgressBar
            total={total}
            segments={[{ value: covered, className: 'bg-bruin-500', label: 'Covered' }]}
          />
          <div className="mt-1 text-[11px] text-slate-400">
            Goal: every candidate at {target}+ comparisons
          </div>
        </div>

        <div>
          <div className="mb-1.5 flex items-baseline justify-between text-xs">
            <span className="font-semibold text-slate-700">Connected into one ranking</span>
            <span className="tabular text-slate-500">
              {groups} group{groups === 1 ? '' : 's'} · goal 1
            </span>
          </div>
          <ProgressBar
            total={total}
            segments={[
              {
                value: summary.largest_component_size,
                className: ready ? 'bg-success' : 'bg-bruin-500',
                label: 'Largest group',
              },
            ]}
          />
          <div className="mt-1 text-[11px] text-slate-400">
            {groups <= 1
              ? 'The whole pool is one connected group.'
              : `Largest group covers ${summary.largest_component_size} of ${total} candidates`}
          </div>
        </div>
      </div>

      {/* Reviewing progress */}
      <div>
        <div className="mb-2 flex items-baseline justify-between">
          <span className="text-xs font-semibold text-slate-700">Reviewing progress</span>
          <span className="tabular text-xs text-slate-500">
            {judged} of {assigned} comparisons judged ({judgedPct}%)
          </span>
        </div>
        {summary.reviewer_load.length === 0 ? (
          <p className="rounded-lg border border-slate-200 px-3 py-4 text-center text-sm text-slate-400">
            No active reviewers found.
          </p>
        ) : (
          <div className="space-y-2.5 rounded-lg border border-slate-200 p-3">
            {summary.reviewer_load.map((row) => (
              <div key={row.reviewer.id} className="flex items-center gap-3">
                <span className="w-32 shrink-0 truncate text-sm font-medium text-slate-800">
                  {row.reviewer.full_name}
                </span>
                <div className="flex-1">
                  <ProgressBar
                    total={row.assigned}
                    segments={[{ value: row.submitted, className: 'bg-success', label: 'Judged' }]}
                  />
                </div>
                <span className="w-24 shrink-0 text-right tabular text-xs text-slate-500">
                  {row.submitted} / {row.assigned} done
                </span>
                {onOffloadReviewer && row.assigned > row.submitted && (
                  <button
                    type="button"
                    onClick={() => onOffloadReviewer(row.reviewer.id, row.reviewer.full_name)}
                    className="shrink-0 rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-800 hover:bg-amber-100 transition shadow-2xs cursor-pointer"
                    title="Reassign unsubmitted comparisons to other active reviewers"
                  >
                    Offload backlog
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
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
  assigned,
  judged,
  target,
  uncertainty,
}: {
  /** Comparisons this candidate is assigned (judged or not) — what they "get". */
  assigned: number
  /** Of those, how many have been submitted/judged so far. */
  judged: number
  /** Coverage goal from the generator input, for the low-coverage threshold. */
  target: number
  uncertainty: number
}) {
  const lowCoverage = assigned < target
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${
        lowCoverage
          ? 'border-warning/30 bg-warning-bg text-warning-fg'
          : 'border-success/30 bg-success-bg text-success-fg'
      }`}
      title={`${judged} of ${assigned} judged · uncertainty ±${uncertainty.toFixed(2)}`}
    >
      <span className="tabular">{assigned}</span> comparison{assigned === 1 ? '' : 's'}
    </span>
  )
}
