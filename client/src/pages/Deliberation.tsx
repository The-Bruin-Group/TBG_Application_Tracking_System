import { useCallback, useEffect, useMemo, useState, useRef } from 'react'
import {
  advanceCandidate,
  batchAdvanceStage,
  batchSetStatus,
  getCandidateDeliberationDetail,
  getDeliberationAdjustedScores,
  getStageDeliberationData,
  notifyCandidates,
  resetCandidateStageStatus,
  setCandidateStatus,
  toCohortStage,
  type DeliberationCandidateDetail,
} from '../api/deliberation'
import { useCycle } from '../context/CycleContext'
import { COHORT_STAGES, type GradeCohort, type Stage } from '../types'
import { useQuery } from '@tanstack/react-query'
import { useAsync } from '../components/useAsync'
import { adjustedScoresQuery } from '../lib/queries'
import { usePersistedToggle } from '../components/usePersistedToggle'
import { useCandidateFlags } from '../components/useCandidateFlags'
import { passesFlagFilter, visibleFlagCount } from '../lib/deliberationFlags'
import { extractKeywords, type WordFrequency } from '../lib/wordCloud'
import { deliberationNotes, notesMatching } from '../lib/deliberationNotes'
import { analytics } from '../lib/analytics'
import { Button, SectionHeading } from '../components/ui'
import { ExportDecisionsMenu, type DecisionExportGroup } from '../components/ExportDecisionsMenu'
import { exportDecisionCsv, partitionByDecision } from '../lib/decisionExport'
import { ChartIcon, PersonIcon } from '../components/icons'
import {
  CutoffAdvanceModal,
  DeliberationDossier,
  DeliberationHeadshotPanel,
  DeliberationRoster,
  DeliberationStatsPanel,
  type CohortFilter,
  type StatusFilter,
} from '../components/deliberation'

type DeliberationReview = DeliberationCandidateDetail['reviews'][number]

/** A cached candidate detail, with when it was fetched. See DETAIL_STALE_MS. */
interface CachedDetail {
  detail: DeliberationCandidateDetail
  fetchedAt: number
}

/**
 * How long a cached detail's signed resume URL is trusted.
 *
 * The Worker signs Storage objects for an hour (SIGNED_URL_SECONDS), and a
 * deliberation meeting outlives that: a dossier opened at the top of the hour
 * still holds a dead URL at the bottom of the next one. Refreshing well short
 * of the hour means the viewer is never handed an expired link, and the
 * refetch is one lazy read the admin is already waiting on.
 */
const DETAIL_STALE_MS = 45 * 60 * 1000

/** Reviews belonging to the active deliberation round for a candidate detail. */
function reviewsForStage(
  detail: DeliberationCandidateDetail,
  stage: Stage,
): DeliberationReview[] {
  if (stage === 'application') {
    return detail.reviews.filter((r) => r.stage === 'application')
  }
  if (stage === 'coffee_chat') {
    return detail.reviews.filter((r) => r.stage === 'coffee_chat')
  }
  if (stage === 'group_showcase') {
    return detail.reviews.filter(
      (r) => r.stage === 'group_showcase' || r.stage === 'final_round',
    )
  }
  // decision or fallback
  return detail.reviews.filter((r) => r.stage !== 'application')
}

/** Flattens all non-empty note field values across a set of reviews. */
/** Drafts aren't a member's settled view; nothing on this page reads them as notes. */
function submitted(reviews: DeliberationReview[]): DeliberationReview[] {
  return reviews.filter((r) => r.submitted_at)
}

function noteTextsFrom(reviews: DeliberationReview[]): string[] {
  const texts: string[] = []
  for (const r of reviews) {
    for (const val of Object.values(r.note_fields ?? {})) {
      if (val) texts.push(val)
    }
  }
  return texts
}


export default function Deliberation() {
  const { cycle } = useCycle()
  const currentStage: Stage = cycle ? toCohortStage(cycle.current_stage) : 'application'

  const { data: stageData, loading, refetch } = useAsync(
    () => (cycle ? getStageDeliberationData(cycle.id, currentStage) : Promise.resolve(null)),
    [cycle?.id, currentStage],
  )

  // Bias-adjusted scores for candidates in the current deliberation stage.
  // Shared per stage with the applicant drawer and the ranked tables
  // (lib/queries.ts), so arriving here from either reuses what they loaded.
  // Disabled rather than resolving [], which under a shared key would serve this
  // screen's empty answer to theirs.
  const { data: adjustedRows } = useQuery({
    ...adjustedScoresQuery(cycle?.id, currentStage),
    enabled: !!cycle,
  })

  const { data: finalRoundAdjustedRows } = useQuery({
    ...adjustedScoresQuery(cycle?.id, 'final_round'),
    enabled: !!cycle && currentStage === 'group_showcase',
  })

  const adjustedByApp = useMemo(() => {
    const map = new Map<string, { raw_mean: number | null; adjusted_mean: number | null; n_reviews: number }>()
    for (const r of adjustedRows ?? []) {
      const existing = map.get(r.application_id)
      if (!existing || (r.raw_mean !== null && (existing.raw_mean === null || r.n_reviews > existing.n_reviews))) {
        map.set(r.application_id, {
          raw_mean: r.raw_mean,
          adjusted_mean: r.adjusted_mean,
          n_reviews: r.n_reviews,
        })
      }
    }
    return map
  }, [adjustedRows])

  const adjustedFinalRoundByApp = useMemo(() => {
    const map = new Map<string, { raw_mean: number | null; adjusted_mean: number | null; n_reviews: number }>()
    for (const r of finalRoundAdjustedRows ?? []) {
      const existing = map.get(r.application_id)
      if (!existing || (r.raw_mean !== null && (existing.raw_mean === null || r.n_reviews > existing.n_reviews))) {
        map.set(r.application_id, {
          raw_mean: r.raw_mean,
          adjusted_mean: r.adjusted_mean,
          n_reviews: r.n_reviews,
        })
      }
    }
    return map
  }, [finalRoundAdjustedRows])

  // Fetch deliberation voting bias-adjusted scores
  const { data: delibAdjustedRows } = useAsync(
    () => {
      if (!cycle) return Promise.resolve([])
      if (currentStage === 'group_showcase') {
        return Promise.all([
          getDeliberationAdjustedScores(cycle.id, 'group_showcase'),
          getDeliberationAdjustedScores(cycle.id, 'final_round'),
        ]).then(([a, b]) => [...a, ...b])
      }
      return getDeliberationAdjustedScores(cycle.id, currentStage)
    },
    [cycle?.id, currentStage],
  )

  const delibByApp = useMemo(() => {
    const map = new Map<
      string,
      {
        raw_mean: number | null
        adjusted_mean: number | null
        n_reviews: number
        low_score: number | null
        high_score: number | null
      }
    >()
    for (const r of delibAdjustedRows ?? []) {
      const existing = map.get(r.application_id)
      if (!existing || (r.raw_mean !== null && (existing.raw_mean === null || r.n_reviews > existing.n_reviews))) {
        map.set(r.application_id, {
          raw_mean: r.raw_mean,
          adjusted_mean: r.adjusted_mean,
          n_reviews: r.n_reviews,
          low_score: r.low_score,
          high_score: r.high_score,
        })
      }
    }
    return map
  }, [delibAdjustedRows])

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [cohortFilter, setCohortFilter] = useState<CohortFilter>('all')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [flaggedOnly, setFlaggedOnly] = useState(false)
  const [selectedAppIds, setSelectedAppIds] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [cutoffCount, setCutoffCount] = useState<number>(10)
  const [showCutoffModal, setShowCutoffModal] = useState(false)
  const [showStats, toggleStats] = usePersistedToggle(
    'tbg_deliberation_show_stats',
    () => typeof window === 'undefined' || window.innerWidth >= 1280,
  )
  const [showHeadshot, toggleHeadshot] = usePersistedToggle(
    'tbg_deliberation_show_headshot',
    () => false,
  )
  const showRightRail = showStats || showHeadshot

  // An admin's own "come back to this one" marks for the round, saved per
  // browser (lib/deliberationFlags.ts). Nothing here is shared or on the
  // server, so flagging never waits on a request or refetches the roster.
  const { flags, toggleFlag } = useCandidateFlags(cycle?.id, currentStage)

  const candidates = stageData?.candidates ?? []

  // Ensure an initial candidate is selected
  useEffect(() => {
    if (candidates.length > 0) {
      if (!selectedId || !candidates.some((c) => c.application.id === selectedId)) {
        setSelectedId(candidates[0].application.id)
      }
    } else {
      setSelectedId(null)
    }
  }, [candidates, selectedId])

  // Filtered candidate list
  const filteredCandidates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return candidates.filter((c) => {
      if (cohortFilter !== 'all') {
        const cohort = c.application.cohort as GradeCohort
        if (cohort !== cohortFilter) {
          return false
        }
      }
      if (statusFilter === 'undecided' && (c.application.status !== 'in_progress' || c.application.stage !== currentStage)) {
        return false
      }
      if (statusFilter === 'advancing') {
        const isAdv =
          c.application.status !== 'rejected' &&
          (c.application.stage !== currentStage || c.application.status === 'accepted')
        if (!isAdv) return false
      }
      if (statusFilter === 'rejected' && c.application.status !== 'rejected') return false

      // Orthogonal to the decision filter above, not another value of it: a
      // flagged candidate can also be advancing, which is the pair worth seeing.
      if (!passesFlagFilter(flags, c.application.id, flaggedOnly)) return false

      if (!q) return true
      return (
        c.application.full_name.toLowerCase().includes(q) ||
        c.application.email.toLowerCase().includes(q) ||
        c.application.major.toLowerCase().includes(q)
      )
    })
  }, [candidates, searchQuery, cohortFilter, statusFilter, currentStage, flags, flaggedOnly])

  // Selected candidate detail
  const activeCandidate = useMemo(
    () => candidates.find((c) => c.application.id === selectedId) ?? null,
    [candidates, selectedId],
  )

  // Reviews, essay responses, and the signed resume link are loaded lazily per
  // candidate (the roster stays lightweight), and cached by application id so
  // arrowing back to a candidate doesn't refetch.
  const [detailCache, setDetailCache] = useState<Map<string, CachedDetail>>(new Map())
  const [detailLoading, setDetailLoading] = useState(false)
  const [selectedTerm, setSelectedTerm] = useState<WordFrequency | null>(null)
  const activeDetail = selectedId ? detailCache.get(selectedId)?.detail ?? null : null

  // Reset keyword filter when switching candidate or stage
  useEffect(() => {
    setSelectedTerm(null)
  }, [selectedId, currentStage])

  // Reviews filtered for the active deliberation round
  const stageReviews = useMemo(
    () => (activeDetail ? reviewsForStage(activeDetail, currentStage) : []),
    [activeDetail, currentStage],
  )

  // Other cached candidates' notes for this stage, used as the TF-IDF corpus so
  // terms distinctive to this candidate outrank pool-wide filler. The corpus
  // grows opportunistically as members browse candidates (no extra fetching).
  const corpus = useMemo(() => {
    const docs: string[][] = []
    for (const [id, cached] of detailCache) {
      if (id === selectedId) continue
      const texts = noteTextsFrom(submitted(reviewsForStage(cached.detail, currentStage)))
      if (texts.length) docs.push(texts)
    }
    return docs
  }, [detailCache, selectedId, currentStage])

  // Extract descriptive keywords (TF-IDF weighted, with phrases) from submitted
  // member notes — the same notes the list below shows, so every word in the
  // cloud can be found by clicking it.
  const candidateKeywords = useMemo(() => {
    const texts = noteTextsFrom(submitted(stageReviews))
    if (texts.length === 0) return []
    return extractKeywords(texts, { corpus, pos: true, sentiment: true })
  }, [stageReviews, corpus])

  // The round's member notes as Deliberation shows them: anonymous, submitted only
  const stageNotes = useMemo(() => deliberationNotes(stageReviews), [stageReviews])

  // Notes optionally filtered by the selected keyword's surface forms
  const displayedNotes = useMemo(
    () => (selectedTerm ? notesMatching(stageNotes, selectedTerm.surfaceForms) : stageNotes),
    [stageNotes, selectedTerm],
  )

  const fetchDetail = useCallback(async (appId: string): Promise<DeliberationCandidateDetail> => {
    const detail = await getCandidateDeliberationDetail(appId)
    setDetailCache((prev) => new Map(prev).set(appId, { detail, fetchedAt: Date.now() }))
    return detail
  }, [])

  const cachedSelected = selectedId ? detailCache.get(selectedId) : undefined
  const selectedIsFresh = !!cachedSelected && Date.now() - cachedSelected.fetchedAt < DETAIL_STALE_MS

  useEffect(() => {
    if (!selectedId || selectedIsFresh) return
    let cancelled = false
    setDetailLoading(true)
    fetchDetail(selectedId)
      .catch(() => {
        // Leave uncached; the panel renders its empty states.
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [selectedId, selectedIsFresh, fetchDetail])

  /**
   * A resume URL the viewer can load right now.
   *
   * Selecting a candidate refreshes a stale detail already, but only on a
   * render — an admin can sit on one dossier past the signed URL's hour and
   * then open the resume. So the age is re-checked here, at the click, rather
   * than trusted from the last render.
   */
  const openResume = useCallback(async (): Promise<string | null> => {
    if (!selectedId) return null
    const cached = detailCache.get(selectedId)
    if (cached && Date.now() - cached.fetchedAt < DETAIL_STALE_MS) return cached.detail.resumeUrl
    return (await fetchDetail(selectedId)).resumeUrl
  }, [selectedId, detailCache, fetchDetail])

  // Keyboard navigation for meeting walkthrough
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (['input', 'textarea'].includes((e.target as HTMLElement)?.tagName?.toLowerCase())) {
        return
      }
      // A walkthrough keystroke must not move the selection out from under an
      // open overlay — the resume drawer would then be showing the previous
      // candidate's PDF. Drawer renders the dialog role, so this covers every
      // slide-over rather than just this one.
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) {
        return
      }
      if (e.key === 'ArrowDown' || e.key === 'j') {
        e.preventDefault()
        const idx = filteredCandidates.findIndex((c) => c.application.id === selectedId)
        if (idx >= 0 && idx < filteredCandidates.length - 1) {
          setSelectedId(filteredCandidates[idx + 1].application.id)
        }
      } else if (e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault()
        const idx = filteredCandidates.findIndex((c) => c.application.id === selectedId)
        if (idx > 0) {
          setSelectedId(filteredCandidates[idx - 1].application.id)
        }
      } else if (e.key === 'f') {
        // Flagging is local, so this is safe to fire mid-advance — unlike a
        // decision, it has no request to race.
        e.preventDefault()
        if (selectedId) toggleFlag(selectedId)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [filteredCandidates, selectedId, toggleFlag])

  // Stage transition properties
  const isFinalStage = currentStage === 'group_showcase' || currentStage === 'decision'
  const nextCohortStage = COHORT_STAGES[COHORT_STAGES.indexOf(currentStage) + 1]

  // The same advancing/rejected/undecided split drives both the numbers panel
  // and the CSV export, so it is computed once.
  const decisionGroups = useMemo(
    () => partitionByDecision(candidates, currentStage),
    [candidates, currentStage],
  )

  // Metric summaries
  const metrics = useMemo(
    () => ({
      total: candidates.length,
      advancing: decisionGroups.advancing.length,
      rejected: decisionGroups.rejected.length,
      undecided: decisionGroups.undecided.length,
    }),
    [candidates, decisionGroups],
  )

  function handleExport(group: DecisionExportGroup) {
    exportDecisionCsv(group, decisionGroups, cycle?.name, currentStage)
  }



  // Action handlers
  async function handleAdvanceSingle(appId: string) {
    setBusy(true)
    try {
      if (isFinalStage) {
        await setCandidateStatus(appId, 'accepted')
      } else {
        await advanceCandidate(appId)
      }
      analytics.advanceCandidate({ stage: currentStage, candidate_id: appId })
      await refetch()
    } finally {
      setBusy(false)
    }
  }

  async function handleRejectSingle(appId: string) {
    setBusy(true)
    try {
      await setCandidateStatus(appId, 'rejected')
      analytics.rejectCandidate({ stage: currentStage, candidate_id: appId })
      await refetch()
    } finally {
      setBusy(false)
    }
  }

  async function handleResetSingle(appId: string) {
    setBusy(true)
    try {
      await resetCandidateStageStatus(appId, currentStage)
      await refetch()
    } finally {
      setBusy(false)
    }
  }

  async function handleBatchAdvance() {
    const ids = Array.from(selectedAppIds)
    if (ids.length === 0) return
    setBusy(true)
    try {
      if (isFinalStage) {
        await batchSetStatus(ids, 'accepted')
      } else if (nextCohortStage) {
        await batchAdvanceStage(ids, nextCohortStage)
      }
      analytics.batchAdvance({ stage: currentStage, count: ids.length })
      setSelectedAppIds(new Set())
      await refetch()
    } finally {
      setBusy(false)
    }
  }

  async function handleBatchReject() {
    const ids = Array.from(selectedAppIds)
    if (ids.length === 0) return
    setBusy(true)
    try {
      await batchSetStatus(ids, 'rejected')
      setSelectedAppIds(new Set())
      await refetch()
    } finally {
      setBusy(false)
    }
  }

  async function handleCutoffAdvance() {
    const topCandidates = filteredCandidates.slice(0, cutoffCount)
    const ids = topCandidates.map((c) => c.application.id)
    if (ids.length === 0) return
    setBusy(true)
    try {
      if (isFinalStage) {
        await batchSetStatus(ids, 'accepted')
      } else if (nextCohortStage) {
        await batchAdvanceStage(ids, nextCohortStage)
      }
      setShowCutoffModal(false)
      await refetch()
    } finally {
      setBusy(false)
    }
  }

  async function handleBatchNotify() {
    const ids = Array.from(selectedAppIds)
    if (ids.length === 0) return
    if (!window.confirm(`Are you sure you want to send emails to ${ids.length} selected candidate(s)?`)) return
    setBusy(true)
    try {
      const result = await notifyCandidates(ids)
      alert(`Sent ${result.sent} emails. Skipped ${result.skipped} (no decision or no template). Errors: ${result.errors}`)
      setSelectedAppIds(new Set())
      await refetch()
    } catch (e: any) {
      alert(`Error sending emails: ${e.message}`)
    } finally {
      setBusy(false)
    }
  }

  const lastHeadshotRefetch = useRef(Date.now())
  /**
   * Called when the headshot panel's image fails to load, most likely because
   * the roster's signed URL (1 hour) expired mid-meeting. The panel already
   * shows its "unavailable" fallback; this decides whether to recover.
   */ 
  function handleHeadshotError() {
    const timedistance = Date.now() - lastHeadshotRefetch.current
    if (timedistance < 55 * 60 * 1000 ){
      return
    } 
    lastHeadshotRefetch.current = Date.now()
    refetch()
  }

  function toggleSelectApp(id: string, e: React.MouseEvent) {
    e.stopPropagation()
    const next = new Set(selectedAppIds)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setSelectedAppIds(next)
  }

  return (
    <div className="flex h-[calc(100vh-7.5rem)] flex-col space-y-4">
      <SectionHeading
        title="Deliberation"
        subtitle="Live ranking, candidate review calibration, and batch cohort advancement"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <ExportDecisionsMenu
              advancingCount={decisionGroups.advancing.length}
              rejectedCount={decisionGroups.rejected.length}
              undecidedCount={decisionGroups.undecided.length}
              disabled={loading}
              onExport={handleExport}
            />
            <Button
              variant={showHeadshot ? 'secondary' : 'primary'}
              size="sm"
              onClick={toggleHeadshot}
              className="flex items-center gap-1.5 text-xs py-1"
              title={showHeadshot ? 'Hide headshot panel' : 'Show headshot panel'}
            >
              <PersonIcon />
              <span>{showHeadshot ? 'Hide Headshot' : 'View Headshot'}</span>
            </Button>
            <Button
              variant={showStats ? 'secondary' : 'primary'}
              size="sm"
              onClick={toggleStats}
              className="flex items-center gap-1.5 text-xs py-1"
              title={showStats ? 'Hide numbers panel' : 'Show numbers panel'}
            >
              <ChartIcon />
              <span>{showStats ? 'Hide Numbers' : 'View Numbers'}</span>
            </Button>
          </div>
        }
      />

      {/* Main Interface: 3-column when the right rail (headshot and/or numbers) is open, 2-column when collapsed */}
      <div
        className={`grid min-h-0 flex-1 grid-cols-1 gap-3.5 ${
          showRightRail
            ? 'lg:grid-cols-[280px_1fr_290px] xl:grid-cols-[295px_1fr_310px] 2xl:grid-cols-[320px_1fr_330px]'
            : 'lg:grid-cols-[280px_1fr] xl:grid-cols-[295px_1fr] 2xl:grid-cols-[320px_1fr]'
        }`}
      >
        {/* Leftmost Column: Candidate Roster with Search & Filters */}
        <DeliberationRoster
          filteredCandidates={filteredCandidates}
          selectedId={selectedId}
          onSelectCandidate={setSelectedId}
          selectedAppIds={selectedAppIds}
          onToggleSelectApp={toggleSelectApp}
          onClearSelection={() => setSelectedAppIds(new Set())}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          cohortFilter={cohortFilter}
          onCohortFilterChange={setCohortFilter}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
          flags={flags}
          onToggleFlag={toggleFlag}
          flaggedOnly={flaggedOnly}
          onFlaggedOnlyChange={setFlaggedOnly}
          flagCount={visibleFlagCount(flags, candidates)}
          currentStage={currentStage}
          isFinalStage={isFinalStage}
          onOpenCutoffModal={() => setShowCutoffModal(true)}
          onBatchAdvance={handleBatchAdvance}
          onBatchReject={handleBatchReject}
          onBatchNotify={handleBatchNotify}
          loading={loading}
          busy={busy}
        />

        {/* Middle Column: Rendered Candidate Dossier */}
        <DeliberationDossier
          activeCandidate={activeCandidate}
          currentStage={currentStage}
          nextCohortStage={nextCohortStage}
          isFinalStage={isFinalStage}
          delibByApp={delibByApp}
          adjustedByApp={adjustedByApp}
          adjustedFinalRoundByApp={adjustedFinalRoundByApp}
          activeDetail={activeDetail}
          detailLoading={detailLoading}
          onOpenResume={openResume}
          candidateKeywords={candidateKeywords}
          selectedTerm={selectedTerm}
          onSelectTerm={setSelectedTerm}
          stageReviews={stageReviews}
          notes={stageNotes}
          displayedNotes={displayedNotes}
          onAdvanceSingle={handleAdvanceSingle}
          onRejectSingle={handleRejectSingle}
          onResetSingle={handleResetSingle}
          isFlagged={!!activeCandidate && flags.has(activeCandidate.application.id)}
          onToggleFlag={toggleFlag}
          busy={busy}
        />

        {/* Right Rail: headshot on top, stage numbers below; each collapsible */}
        {showRightRail && (
          <div className="flex min-h-0 flex-col gap-3.5">
            {showHeadshot && (
              <DeliberationHeadshotPanel
                candidate={activeCandidate}
                onClose={toggleHeadshot}
                onImageError={handleHeadshotError}
              />
            )}
            {showStats && (
              // min-h-0 lets the numbers card shrink and scroll instead of overflowing the rail
              <div className="min-h-0 flex-1">
                <DeliberationStatsPanel
                  currentStage={currentStage}
                  metrics={metrics}
                  isFinalStage={isFinalStage}
                  nextCohortStage={nextCohortStage}
                  onClose={toggleStats}
                />
              </div>
            )}
          </div>
        )}
      </div>

      <CutoffAdvanceModal
        isOpen={showCutoffModal}
        onClose={() => setShowCutoffModal(false)}
        cutoffCount={cutoffCount}
        setCutoffCount={setCutoffCount}
        maxAvailable={filteredCandidates.length}
        onConfirm={handleCutoffAdvance}
        busy={busy}
      />
    </div>
  )
}

