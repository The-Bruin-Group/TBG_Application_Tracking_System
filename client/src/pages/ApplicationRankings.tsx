import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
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
import {
  COVERAGE_MIN,
  planCoverage,
  type CoveragePlan,
} from '../lib/pairwiseMatching'
import type { PairwisePreview } from '../api/pairwise'
import { PreFlightPreviewModal } from '../components/pairwise/PreFlightPreviewModal'
import { ActiveReviewerModal } from '../components/pairwise/ActiveReviewerModal'
import { adjustedScoresQuery, applicationsQuery, rankingsQuery, roundSignupsQuery, scoresQuery, teamQuery } from '../lib/queries'
import { defaultReviewerIds, selectionChanges } from '../lib/roundSignups'
import { type RankingRow } from '../api/scoring'
import { useCycle } from '../context/CycleContext'
import {
  GRADE_COHORT_LABELS,
  type Application,
  type GradeCohort,
  type PairwiseAssignmentSummary,
  type Stage,
} from '../types'
import { pageTitle } from '../lib/pageTitles'
import { toCohortStage } from '../api/deliberation'
import { COHORT_ORDER, type CohortFilter } from '../lib/rosterFilters'
import { usePersistedToggle } from '../components/usePersistedToggle'
import { ROSTER_HEADSHOTS_KEY } from '../lib/headshots'
import { Card, LoadError, LoadWarning, ShowPhotosToggle } from '../components/ui'
import { failedLoads } from '../lib/failedLoads'
import {
  ApplicationRankingsTable,
  CoffeeChatRankingsTable,
  FinalRoundRankingsTable,
  Metric,
  PairwiseOperationsPanel,
} from '../components/rankings'


/**
 * Admin ranking view across all recruitment stages.
 *
 * Evaluation view is locked to the active cycle recruitment round:
 * - Application Review: Bradley-Terry strength scores & pairwise assignment generator.
 * - Coffee Chats: Consensus rubric scores & reviewer completion metrics.
 * - Showcase & Final Round: Combined interview scores & class size target alignment.
 *
 * Each stage view provides direct access to launch interactive Deliberation Mode.
 */
export default function ApplicationRankings() {
  const { cycle } = useCycle()

  const queryClient = useQueryClient()

  const currentStage: Stage = cycle ? toCohortStage(cycle.current_stage) : 'application'
  const isApplicationReview = currentStage === 'application'

  /**
   * Each read below is enabled only in the round whose view uses it. This
   * screen renders exactly one round's view, but used to fetch every round's
   * data on every visit — the whole pairwise apparatus during coffee chats, the
   * rubric scores during resume review.
   *
   * Loading flags are isLoading, not isPending: a disabled query is pending
   * forever, which would hold the tables on a spinner in every round that
   * doesn't need that read.
   */
  const pairwiseEnabled = !!cycle && isApplicationReview

  // Shared with Applicants and Check-in (lib/queries.ts): the same cohort, the
  // same key, fetched once across all three.
  const appsLoad = useQuery({
    ...applicationsQuery(cycle?.id),
    enabled: !!cycle,
  })
  const { data: apps, isLoading: appsLoading } = appsLoad

  // The cohort dropdown only filters the ranked-pool table below; generation,
  // rebalance, and the coverage summary all operate across every cohort.
  const [cohortFilter, setCohortFilter] = useState<CohortFilter>('all')

  // 1. Round 1 Pairwise Rankings. Fetched across ALL pools: the table filters by
  // cohort and renders one leaderboard ranked by BT score (see applicationRows),
  // so it must not be scoped to a single pool. A candidate's stored `pool` is
  // derived from standing while their displayed cohort is derived from grad year,
  // and the two can disagree (e.g. a freshman-cohort applicant stored in the
  // sophomore_plus pool) — scoping the fetch would hide those rows.
  // Shared with the roster (lib/queries.ts).
  const rankingsLoad = useQuery({
    ...rankingsQuery(cycle?.id),
    enabled: pairwiseEnabled,
  })
  const { data: rankings, isLoading: rankingsLoading } = rankingsLoad

  // 2b. Reviewer-bias-adjusted coffee chat scores. The plain mean conflates a
  // candidate with the leniency of whoever happened to review them; the additive
  // model in Postgres separates the two. Shown alongside the mean, never instead
  // of it, so a large gap between the pair is itself visible.
  // Shared per stage with the applicant drawer and deliberation (lib/queries.ts).
  // Disabled rather than resolving [], which under a shared key would serve this
  // screen's empty answer to theirs.
  const coffeeChatAdjustedLoad = useQuery({
    ...adjustedScoresQuery(cycle?.id, 'coffee_chat'),
    enabled: !!cycle && currentStage === 'coffee_chat',
  })
  const { data: coffeeChatAdjusted } = coffeeChatAdjustedLoad

  // 2. Multi-Stage Rubric Scores. Shared with the roster (lib/queries.ts). Only
  // the coffee chat and final round views read it.
  const scoresLoad = useQuery({
    ...scoresQuery(cycle?.id),
    enabled: !!cycle && !isApplicationReview,
  })
  const { data: appScores, isLoading: scoresLoading } = scoresLoad

  // 3. Assigned comparisons per candidate (how many each one currently gets,
  // judged or not). Distinct from the ranking's submitted-only comparison_count.
  // The pairwise keys below all start ['pairwise', cycleId] so one invalidation
  // after a generate/prune/rebalance refreshes them together.
  const assignedCountsLoad = useQuery({
    queryKey: ['pairwise', cycle?.id, 'assigned-counts'],
    queryFn: () => getAssignedComparisonCounts(cycle!.id, 'all'),
    enabled: pairwiseEnabled,
  })
  const { data: assignedCounts } = assignedCountsLoad

  // 4. Total comparisons generated across all cohorts.
  const poolCountLoad = useQuery({
    queryKey: ['pairwise', cycle?.id, 'pool-count'],
    queryFn: () => getPoolComparisonCount(cycle!.id, 'all'),
    enabled: pairwiseEnabled,
  })
  const { data: poolComparisonCount } = poolCountLoad

  const [mode, setMode] = useState<'full' | 'top_up'>('full')
  const [generating, setGenerating] = useState(false)
  const [rebalancing, setRebalancing] = useState(false)
  const [pruning, setPruning] = useState(false)
  const [lastSummary, setLastSummary] = useState<PairwiseAssignmentSummary | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionSuccess, setActionSuccess] = useState<string | null>(null)

  // Team reviewers & active reviewer selection
  const teamLoad = useQuery({
    ...teamQuery(cycle?.id, 'application'),
    enabled: pairwiseEnabled,
  })
  const { data: teamMembers } = teamLoad
  const signupsLoad = useQuery({
    ...roundSignupsQuery(cycle?.id),
    enabled: pairwiseEnabled,
  })
  const { data: signups, error: signupsError } = signupsLoad
  // null = the default (whoever signed up); a list = this admin's own pick,
  // which lasts for this visit only.
  const [activeReviewerIds, setActiveReviewerIds] = useState<string[] | null>(null)
  const [reviewerModalOpen, setReviewerModalOpen] = useState(false)

  // Deactivated accounts cannot sign in, so they can never judge a comparison:
  // they are not offered, and "everyone" means everyone who can.
  const activeMembers = useMemo(
    () => (teamMembers ?? []).filter((m) => m.user.is_active !== false),
    [teamMembers],
  )

  const signedUpIds = useMemo(
    () => signups?.filter((s) => s.stage === 'application').map((s) => s.user_id) ?? null,
    [signups],
  )
  // Empty until the sign-ups load, and if they fail to: that blocks Generate
  // with "pick at least one", rather than quietly planning for everyone.
  const defaultIds = useMemo(
    () => (signedUpIds ? defaultReviewerIds(activeMembers.map((m) => m.user.id), signedUpIds) : []),
    [signedUpIds, activeMembers],
  )
  const effectiveActiveReviewerIds = activeReviewerIds ?? defaultIds
  const reviewerSource =
    activeReviewerIds !== null
      ? 'Your own pick, for this visit only.'
      : signupsError
        ? 'Sign-ups could not be loaded.'
        : !signedUpIds
          ? null
          : signedUpIds.length > 0
            ? 'Everyone signed up for Resume Review.'
            : 'Nobody has signed up for Resume Review yet, so everyone is included.'

  /**
   * Comparisons per candidate, decided by reviewer room rather than typed in
   * (#164): the most, from 8 to 12, that the selected reviewers can carry
   * under the 80-comparison cap. A live estimate from what this screen has
   * loaded; Preview and Generate recompute it from a fresh snapshot.
   */
  const coveragePlan = useMemo<CoveragePlan | null>(() => {
    if (!apps || !assignedCounts || !teamMembers || (!signedUpIds && !activeReviewerIds)) return null
    const loads = new Map(teamMembers.map((m) => [m.user.id, m.assigned]))
    const chosen = new Set(effectiveActiveReviewerIds)
    return planCoverage({
      candidates: apps
        .filter((a) => a.stage === 'application' && a.status !== 'withdrawn' && a.pool)
        .map((a) => ({ id: a.id, pool: a.pool! })),
      currentCoverage: assignedCounts,
      reviewerLoads: activeMembers
        .filter((m) => chosen.has(m.user.id))
        .map((m) => ({ id: m.user.id, assigned: loads.get(m.user.id) ?? 0 })),
    })
  }, [apps, assignedCounts, teamMembers, activeMembers, effectiveActiveReviewerIds, signedUpIds, activeReviewerIds])

  // What prune, the coverage summary and the tables measure against. Falls back
  // to the minimum while loading or blocked, the least anyone will be given.
  const targetCoverage = coveragePlan?.coverage ?? COVERAGE_MIN

  // Pre-flight preview modal
  const [previewModalOpen, setPreviewModalOpen] = useState(false)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewResult, setPreviewResult] = useState<PairwisePreview | null>(null)

  // Invalidate stale pre-flight preview result whenever generation parameters change
  const reviewerKey = effectiveActiveReviewerIds.join(',')
  useEffect(() => {
    setPreviewResult(null)
  }, [targetCoverage, mode, reviewerKey])

  const summaryLoad = useQuery({
    queryKey: ['pairwise', cycle?.id, 'summary', targetCoverage],
    queryFn: () => getPairwiseSummary(cycle!.id, 'all', targetCoverage),
    enabled: pairwiseEnabled,
  })
  const { data: assignmentSummary, isLoading: summaryLoading } = summaryLoad

  /**
   * After a generate, prune, reassign or rebalance. Replaces the four refetch
   * calls the useAsync version needed, and reaches further than they did:
   * reviewers' comparison queues (ApplicationCompare's 'pairwise-queue' key)
   * change too, and are cached now rather than refetched on every visit, so
   * an admin who generates here and then opens Compare would otherwise be
   * shown the queue as it was before. Inactive entries are only marked stale,
   * so this costs nothing until someone opens that screen.
   */
  function invalidatePairwise() {
    if (!cycle) return
    queryClient.invalidateQueries({ queryKey: ['pairwise', cycle.id] })
    queryClient.invalidateQueries({ queryKey: ['pairwise-queue', cycle.id] })
    queryClient.invalidateQueries({ queryKey: rankingsQuery(cycle.id).queryKey })
    // Reviewer loads live on the team list, and the coverage estimate reads
    // them: stale loads would offer room that the last Generate already used.
    queryClient.invalidateQueries({ queryKey: teamQuery(cycle.id, 'application').queryKey })
  }

  const appById = useMemo(
    () => new Map((apps ?? []).map((app) => [app.id, app])),
    [apps],
  )

  // Every ranked candidate still in the application round (all cohorts) — the
  // rows of the application leaderboard.
  //
  // The stage filter lives here, not in the RPC. application_rankings() ranks
  // everyone who was ever in the round, so that advancing someone neither
  // discards their comparisons nor shifts everyone else's score; which of those
  // candidates a screen lists is the screen's call. This one lists the round's
  // current occupants, as it always has — now with scores that hold still.
  const rankedRows = useMemo(() => {
    return (rankings ?? [])
      .map((ranking) => ({
        ranking,
        app: appById.get(ranking.application_id) ?? null,
      }))
      .filter(
        (row): row is { ranking: RankingRow; app: Application } =>
          row.app !== null && row.app.stage === 'application',
      )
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
    const adjustedByApp = new Map((coffeeChatAdjusted ?? []).map((a) => [a.application_id, a]))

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
          adjusted: adjustedByApp.get(app.id)?.adjusted_mean ?? null,
        }
      })
      .sort((a, b) => {
        const aVal = a.mean ?? -1
        const bVal = b.mean ?? -1
        if (aVal !== bVal) return bVal - aVal
        return a.app.full_name.localeCompare(b.app.full_name)
      })
    // coffeeChatAdjusted was missing here, so the adjusted column stayed blank
    // whenever those scores landed after the roster and scores did.
  }, [apps, appScores, coffeeChatAdjusted, cohortFilter])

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

  // Without these the table would say nobody is ranked. The rest only leave gaps.
  type Load = { data: unknown; isError: boolean; refetch: () => unknown }
  const tableFailed = failedLoads<Load>([appsLoad, isApplicationReview ? rankingsLoad : scoresLoad])
  const missing = failedLoads<Load>(
    isApplicationReview
      ? [assignedCountsLoad, poolCountLoad, teamLoad, signupsLoad, summaryLoad]
      : currentStage === 'coffee_chat'
        ? [coffeeChatAdjustedLoad]
        : [],
  )
  const tableError = (
    <Card>
      <LoadError title="Couldn't load the rankings" onRetry={() => tableFailed.forEach((load) => void load.refetch())} />
    </Card>
  )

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
      // Always the explicit list: left undefined, the planner would fall back
      // to every staff account rather than the reviewers shown as selected.
      const summary = await generatePairwiseAssignments({
        cycleId: cycle.id,
        pool: 'all',
        activeReviewerIds: effectiveActiveReviewerIds,
        mode,
      })
      setLastSummary(summary)
      const per = summary.coveragePlan.coverage
      setActionSuccess(
        summary.created === 0
          ? `Nothing to add: every candidate already has ${per} comparisons, the most these reviewers can carry. Add reviewers to raise it (up to 12).`
          : `Created ${summary.created} new comparison${summary.created === 1 ? '' : 's'}, ${per} per candidate.`,
      )
      invalidatePairwise()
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
        activeReviewerIds: effectiveActiveReviewerIds,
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
      invalidatePairwise()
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
      const left = res.totalOpen - res.moved
      const moved = `Reassigned ${res.moved} open comparison${res.moved === 1 ? '' : 's'} from ${reviewerName}.`
      setActionSuccess(
        left > 0
          ? `${moved} ${left} stayed, because every other active reviewer already has the same pair${left === 1 ? '' : 's'}.`
          : moved,
      )
      invalidatePairwise()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : `Failed to offload reviewer ${reviewerName}.`)
    }
  }

  async function handleRebalance() {
    if (!cycle) return
    if (effectiveActiveReviewerIds.length === 0) {
      setActionError('No active reviewers selected. Please select at least one reviewer.')
      return
    }
    // Anyone not selected gives up all their open work, so a pick narrowed for
    // one top-up must not strip the rest of the team by surprise.
    const chosen = new Set(effectiveActiveReviewerIds)
    const losing = (teamMembers ?? []).filter((m) => !chosen.has(m.user.id) && m.assigned > m.complete)
    if (
      losing.length > 0 &&
      !window.confirm(
        `Rebalance across the ${chosen.size} selected reviewer${chosen.size === 1 ? '' : 's'}? ` +
          `Unfinished comparisons held by ${losing.map((m) => m.user.full_name).join(', ')} will be handed to them, ` +
          'which may take some past 80. Submitted comparisons stay as they are.',
      )
    ) {
      return
    }
    setRebalancing(true)
    setActionError(null)
    setActionSuccess(null)
    try {
      // Evens out each member's TOTAL comparisons (submitted + open) per cohort;
      // members already ahead on completed work receive nothing further.
      const summary = await rebalancePairwiseAssignments({
        cycleId: cycle.id,
        targetComparisonsPerApplicant: targetCoverage,
        reviewerIds: effectiveActiveReviewerIds,
      })
      setLastSummary(summary)
      setActionSuccess(`Rebalanced ${summary.moved ?? 0} assignment${(summary.moved ?? 0) === 1 ? '' : 's'} across reviewers.`)
      invalidatePairwise()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to rebalance reviewer load.')
    } finally {
      setRebalancing(false)
    }
  }

  /**
   * Photos in the ranked tables, off by default and sharing the roster's
   * preference. None of these tables is virtualized, so one scroll with photos
   * on fetches every candidate's full-size upload — see lib/headshots.ts.
   */
  const [showHeadshots, toggleHeadshots] = usePersistedToggle(ROSTER_HEADSHOTS_KEY, () => false)
  const photoToggle = <ShowPhotosToggle checked={showHeadshots} onToggle={toggleHeadshots} />

  // Cohort filter — lives in each ranked-table header (its "topbar"), not the page header.
  const cohortSelect = (
    <select
      value={cohortFilter}
      onChange={(event) => setCohortFilter(event.target.value as CohortFilter)}
      className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs outline-none focus:border-bruin-500 shadow-xs"
    >
      <option value="all">All cohorts</option>
      {COHORT_ORDER.map((cohort) => (
        <option key={cohort} value={cohort}>
          {GRADE_COHORT_LABELS[cohort]}
        </option>
      ))}
    </select>
  )

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-display text-2xl font-bold tracking-tight text-bruin-900">
              {pageTitle('/rankings', currentStage)}
            </h1>
          </div>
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
            to="/deliberation"
            className="inline-flex items-center gap-2 rounded-lg bg-gold-400 px-4 py-2 text-sm font-bold text-bruin-900 shadow-sm transition hover:bg-gold-500"
          >
            Begin Deliberation Here
          </Link>
        </div>
      </div>

      {missing.length > 0 && (
        <LoadWarning onRetry={() => missing.forEach((load) => void load.refetch())}>
          {isApplicationReview
            ? 'Some reviewer and coverage numbers didn’t load.'
            : 'The bias-adjusted scores didn’t load.'}
        </LoadWarning>
      )}

      {/* ========================================================================= */}
      {/* STAGE 1: APPLICATION (RESUME) ROUND */}
      {/* ========================================================================= */}
      {currentStage === 'application' && (
        <div className="space-y-6">

          {/* Assignment Generator Panel */}
          <PairwiseOperationsPanel
            coveragePlan={coveragePlan}
            mode={mode}
            onModeChange={(m) => {
              setMode(m)
              setPreviewResult(null)
            }}
            activeReviewerCount={effectiveActiveReviewerIds.length}
            totalReviewerCount={activeMembers.length}
            reviewerSource={reviewerSource}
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
          {tableFailed.length > 0 ? (
            tableError
          ) : (
            <ApplicationRankingsTable
              applicationRows={applicationRows}
              targetCoverage={targetCoverage}
              assignedCounts={assignedCounts}
              cohortSelect={cohortSelect}
              photoToggle={photoToggle}
              showHeadshots={showHeadshots}
              loading={loading}
            />
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* STAGE 2: COFFEE CHATS ROUND */}
      {/* ========================================================================= */}
      {(currentStage === 'coffee_chat' || currentStage === 'group_showcase') && tableFailed.length > 0 && tableError}
      {currentStage === 'coffee_chat' && tableFailed.length === 0 && (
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
            photoToggle={photoToggle}
            showHeadshots={showHeadshots}
            loading={loading}
          />
        </div>
      )}

      {/* ========================================================================= */}
      {/* STAGE 3: SHOWCASE & FINAL ROUND */}
      {/* ========================================================================= */}
      {currentStage === 'group_showcase' && tableFailed.length === 0 && (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-3">
            <Metric label="Finalists" value={finalRoundRows.length} />
            <Metric
              label="Selected / Accepted"
              value={finalRoundRows.filter((r) => r.app.status === 'accepted').length}
            />
            <Metric
              label="Remaining Undecided"
              value={finalRoundRows.filter((r) => r.app.status === 'in_progress').length}
            />
          </div>

          <FinalRoundRankingsTable
            finalRoundRows={finalRoundRows}
            cohortSelect={cohortSelect}
            photoToggle={photoToggle}
            showHeadshots={showHeadshots}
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
        title="Active reviewers"
        description="Select who should receive new comparisons. This does not change anyone's sign-up."
        onSave={(ids) => {
          // Back on the default list means following it again as sign-ups change.
          const { added, removed } = selectionChanges(defaultIds, ids)
          setActiveReviewerIds(added.length + removed.length === 0 ? null : ids)
          setPreviewResult(null)
        }}
        activeMembers={activeMembers}
        selectedIds={effectiveActiveReviewerIds}
        defaultIds={defaultIds}
      />
    </div>
  )
}

