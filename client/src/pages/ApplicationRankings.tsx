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
import { toCohortStage } from '../api/deliberation'
import { useAsync } from '../components/useAsync'
import {
  ApplicationRankingsTable,
  CoffeeChatRankingsTable,
  FinalRoundRankingsTable,
  Metric,
  PairwiseOperationsPanel,
} from '../components/rankings'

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
          <PairwiseOperationsPanel
            targetCoverage={targetCoverage}
            onTargetCoverageChange={(cov) => {
              setTargetCoverage(cov)
              setPreviewResult(null)
            }}
            mode={mode}
            onModeChange={(m) => {
              setMode(m)
              setPreviewResult(null)
            }}
            activeReviewerCount={effectiveActiveReviewerIds.length}
            totalReviewerCount={activeMembers.length}
            onOpenReviewerModal={() => setReviewerModalOpen(true)}
            onPreview={handlePreview}
            previewLoading={previewLoading}
            onGenerateAssignments={handleGenerateAssignments}
            generating={generating}
            onPrune={handlePrune}
            pruning={pruning}
            onRebalance={handleRebalance}
            rebalancing={rebalancing}
            cyclePresent={Boolean(cycle)}
            poolComparisonCount={poolComparisonCount ?? null}
            actionSuccess={actionSuccess}
            onDismissSuccess={() => setActionSuccess(null)}
            actionError={actionError}
            onDismissError={() => setActionError(null)}
            summaryLoading={summaryLoading}
            assignmentSummary={assignmentSummary ?? null}
            lastSummary={lastSummary}
            onOffloadReviewer={handleOffloadReviewer}
          />

          {/* Rankings Table */}
          <ApplicationRankingsTable
            applicationRows={applicationRows}
            targetCoverage={targetCoverage}
            assignedCounts={assignedCounts}
            cohortSelect={cohortSelect}
            loading={loading}
          />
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

          <CoffeeChatRankingsTable
            coffeeChatRows={coffeeChatRows}
            cohortSelect={cohortSelect}
            loading={loading}
          />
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

          <FinalRoundRankingsTable
            finalRoundRows={finalRoundRows}
            targetClassSize={cycle?.target_class_size ?? 12}
            cohortSelect={cohortSelect}
            loading={loading}
          />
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

