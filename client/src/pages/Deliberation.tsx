import { useCallback, useEffect, useMemo, useState, useRef } from 'react'
import {
  advanceCandidate,
  batchAdvanceStage,
  resetCandidateStageStatus,
  sendRoundEmails,
  setCandidateFlag,
  setCandidateStatus,
  type SeenCandidate,
  toCohortStage,
  type DeliberationCandidateDetail,
} from '../api/deliberation'
import { useCycle } from '../context/CycleContext'
import { COHORT_STAGES, type Stage } from '../types'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  adjustedScoresQuery,
  applicationsQuery,
  deliberationVoteTallyQuery,
  deliberationDetailQuery,
  deliberationRosterQuery,
  makeupQuery,
} from '../lib/queries'
import { talliesByApp } from '../lib/deliberationVotes'
import { MAKEUP_STAGES } from '../lib/makeups'
import { usePersistedToggle } from '../components/usePersistedToggle'
import { extractKeywords, type WordFrequency } from '../lib/wordCloud'
import { deliberationNotes, notesMatching } from '../lib/deliberationNotes'
import {
  countByCohort,
  keepVisibleSelection,
  matchesCohort,
  matchesSearchAndStatus,
  rankCandidates,
  selectAllState,
} from '../lib/rosterFilters'
import { analytics } from '../lib/analytics'
import { ApiError } from '../lib/api'
import { failedLoads } from '../lib/failedLoads'
import { Button, Card, LoadError, LoadWarning, SectionHeading } from '../components/ui'
import { ExportDecisionsMenu, type DecisionExportGroup } from '../components/ExportDecisionsMenu'
import { correctionNotice, sendSummary } from '../lib/emailRecipients'
import { exportDecisionCsv, partitionByDecision } from '../lib/decisionExport'
import { ChartIcon, PersonIcon } from '../components/icons'
import {
  BatchDecisionModal,
  DeliberationDossier,
  DeliberationHeadshotPanel,
  DeliberationRoster,
  DeliberationStatsPanel,
  type CohortFilter,
  type DeliberationReview,
  type StatusFilter,
} from '../components/deliberation'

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


/**
 * How long an opened candidate's detail is reused before it is read again.
 *
 * This is also the gcTime at both call sites below, not just the staleTime.
 * React Query drops an entry nobody is watching after gcTime (5 min by
 * default) and refetches it however fresh it was, so a 30-minute staleTime
 * under the default would have been five minutes in practice: leaving the
 * screen for one dossier check would have thrown away every candidate opened
 * so far. Equal is the tight value — an entry survives any unobserved gap in
 * which it would still have been fresh, and nothing is held past that.
 */
const DETAIL_STALE_MS = 30 * 60_000

/**
 * The cached details, by roster position. Module-level so useQueries can keep
 * its result stable between renders — an inline combine would hand back a new
 * array every render and rebuild the keyword corpus each time.
 */
function detailData(results: { data?: DeliberationCandidateDetail }[]) {
  return results.map((r) => r.data)
}

export default function Deliberation() {
  const { cycle } = useCycle()
  const currentStage: Stage = cycle ? toCohortStage(cycle.current_stage) : 'application'

  const queryClient = useQueryClient()

  /**
   * The round's roster, cached (lib/queries.ts). Every candidate in the round
   * with scores and a headshot URL — the heaviest read here, and the one every
   * advance, reject and email used to refetch through useAsync, along with
   * every visit to the page.
   */
  const rosterKey = deliberationRosterQuery(cycle?.id, currentStage).queryKey
  const rosterLoad = useQuery({ ...deliberationRosterQuery(cycle?.id, currentStage), enabled: !!cycle })
  const { data: stageData, isLoading: loading, refetch } = rosterLoad

  /**
   * After a decision lands. Refetches the roster on screen, and marks the
   * cycle's application list stale: a candidate's stage and status show on the
   * roster, check-in and the ranked tables too, which are cached now rather
   * than refetched on every visit, so without this they would show the old
   * decision for up to staleTime. Marking an inactive entry costs nothing
   * until a screen reading it mounts.
   */
  async function refreshAfterDecision() {
    if (!cycle) return
    queryClient.invalidateQueries({ queryKey: applicationsQuery(cycle.id).queryKey })
    // An advance puts the candidate in the next round's pool for the Groups
    // screen's "not in any group" list.
    queryClient.invalidateQueries({ queryKey: ['groupable', cycle.id] })
    await queryClient.invalidateQueries({ queryKey: rosterKey })
  }

  // Bias-adjusted scores for candidates in the current deliberation stage.
  // Shared per stage with the applicant drawer and the ranked tables
  // (lib/queries.ts), so arriving here from either reuses what they loaded.
  // Disabled rather than resolving [], which under a shared key would serve this
  // screen's empty answer to theirs.
  const adjustedLoad = useQuery({
    ...adjustedScoresQuery(cycle?.id, currentStage),
    enabled: !!cycle,
  })

  const finalRoundAdjustedLoad = useQuery({
    ...adjustedScoresQuery(cycle?.id, 'final_round'),
    enabled: !!cycle && currentStage === 'group_showcase',
  })
  const adjustedRows = adjustedLoad.data
  const finalRoundAdjustedRows = finalRoundAdjustedLoad.data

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

  // Yes and No votes. Cast from the applicant drawer, which invalidates this key.
  const votesLoad = useQuery({
    ...deliberationVoteTallyQuery(cycle?.id, currentStage),
    enabled: !!cycle,
  })
  const voteRows = votesLoad.data
  const votesByApp = useMemo(() => (voteRows ? talliesByApp(voteRows) : null), [voteRows])

  // Make-up scores rank with everyone else's; the badge only says where they
  // came from (#175).
  const makeupLoad = useQuery({
    ...makeupQuery(cycle?.id, currentStage),
    enabled: !!cycle && MAKEUP_STAGES.includes(currentStage),
  })
  const makeupIds = makeupLoad.data
  const makeupAppIds = useMemo(() => new Set(makeupIds ?? []), [makeupIds])

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [cohortFilter, setCohortFilter] = useState<CohortFilter>('all')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [selectedAppIds, setSelectedAppIds] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  // The bulk decision waiting on its confirm dialog, if any.
  const [pendingBatch, setPendingBatch] = useState<'advance' | 'reject' | null>(null)
  const [showStats, toggleStats] = usePersistedToggle(
    'tbg_deliberation_show_stats',
    () => typeof window === 'undefined' || window.innerWidth >= 1280,
  )
  const [showHeadshot, toggleHeadshot] = usePersistedToggle(
    'tbg_deliberation_show_headshot',
    () => false,
  )
  const showRightRail = showStats || showHeadshot

  // Memoized so the per-candidate detail observers below aren't rebuilt, and
  // the effects and memos that depend on this aren't re-run, on every render.
  const candidates = useMemo(() => stageData?.candidates ?? [], [stageData])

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

  /**
   * The roster minus search and decision, but still holding every cohort.
   *
   * This is what the cohort counts are taken from. Counting the fully
   * filtered list instead would zero every cohort except the selected one.
   */
  const searchedCandidates = useMemo(
    () =>
      candidates.filter((c) =>
        matchesSearchAndStatus(c, { searchQuery, statusFilter, currentStage }),
      ),
    [candidates, searchQuery, statusFilter, currentStage],
  )

  const cohortCounts = useMemo(() => countByCohort(searchedCandidates), [searchedCandidates])

  // Taken from the unfiltered roster so a candidate's rank is the same number
  // whichever filter the room has on.
  const ranks = useMemo(() => rankCandidates(candidates, currentStage), [candidates, currentStage])

  // Filtered candidate list
  const filteredCandidates = useMemo(
    () => searchedCandidates.filter((c) => matchesCohort(c, cohortFilter)),
    [searchedCandidates, cohortFilter],
  )

  // Bulk selection only ever covers rows in view (#170). Ticks a filter change
  // hides are dropped here, during render, rather than in an effect: an effect
  // would leave one render in which the bar still counts them.
  const visibleIds = useMemo(
    () => filteredCandidates.map((c) => c.application.id),
    [filteredCandidates],
  )
  const keptSelection = keepVisibleSelection(selectedAppIds, visibleIds)
  if (keptSelection) setSelectedAppIds(keptSelection)
  const selectAll = selectAllState(selectedAppIds, visibleIds)

  // Selected candidate detail
  const activeCandidate = useMemo(
    () => candidates.find((c) => c.application.id === selectedId) ?? null,
    [candidates, selectedId],
  )

  // Reviews, essay responses, and the signed resume link are loaded lazily per
  // candidate (the roster stays lightweight), and cached by application id so
  // arrowing back to a candidate doesn't refetch. This was a Map in component
  // state, so leaving the page and coming back mid-meeting refetched every
  // candidate anyone had opened; the query cache keeps them across visits.
  //
  // staleTime matches what the Map gave: a candidate opened once is not
  // refetched for the rest of the meeting. Thirty minutes keeps the signed
  // resume link (valid an hour) well inside its life.
  const detailLoad = useQuery({
    ...deliberationDetailQuery(selectedId),
    enabled: !!selectedId,
    staleTime: DETAIL_STALE_MS,
    gcTime: DETAIL_STALE_MS,
  })
  const detailLoading = detailLoad.isLoading
  const activeDetail = detailLoad.data ?? null
  const [selectedTerm, setSelectedTerm] = useState<WordFrequency | null>(null)

  // Every candidate detail already in the cache, for the keyword corpus below.
  // Observed with fetching disabled, so this only reads what browsing loaded —
  // it never fetches a detail no one opened.
  const cachedDetails = useQueries({
    queries: candidates.map((c) => ({
      ...deliberationDetailQuery(c.application.id),
      enabled: false,
    })),
    combine: detailData,
  })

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
    cachedDetails.forEach((detail, i) => {
      if (!detail || candidates[i]?.application.id === selectedId) return
      const texts = noteTextsFrom(submitted(reviewsForStage(detail, currentStage)))
      if (texts.length) docs.push(texts)
    })
    return docs
  }, [cachedDetails, candidates, selectedId, currentStage])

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


  /**
   * A resume URL the viewer can load right now.
   *
   * The detail query refreshes on selection, but only on a render — an admin
   * can sit on one dossier past the signed URL's hour and then open the
   * resume. fetchQuery re-checks the cached entry's age at the click and only
   * reads again when it is older than DETAIL_STALE_MS.
   */
  const openResume = useCallback(async (): Promise<string | null> => {
    if (!selectedId) return null
    const detail = await queryClient.fetchQuery({
      ...deliberationDetailQuery(selectedId),
      staleTime: DETAIL_STALE_MS,
      // Set here too so this does not depend on the observer above being
      // mounted to pin the window; React Query keeps the longest gcTime asked
      // for, so the two agreeing is the whole point.
      gcTime: DETAIL_STALE_MS,
    })
    return detail.resumeUrl
  }, [selectedId, queryClient])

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
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [filteredCandidates, selectedId])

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



  // Why the last decision didn't go through, until it is dismissed or another is tried.
  const [actionError, setActionError] = useState<string | null>(null)

  /**
   * Run one decision and say so if it fails; true if it worked. The roster
   * reloads either way: a request that timed out may still have gone through.
   */
  async function decide(failure: string, action: () => Promise<unknown>): Promise<boolean> {
    setBusy(true)
    setActionError(null)
    try {
      await action()
      await refreshAfterDecision()
      return true
    } catch (err) {
      setActionError(`${failure} ${err instanceof Error ? err.message : 'Something went wrong.'}`)
      void refreshAfterDecision()
      return false
    } finally {
      setBusy(false)
    }
  }

  /** The candidate as this page has them, which is what a decision is checked against. */
  const onScreen = (appId: string) => candidates.find((c) => c.application.id === appId)?.application
  const nameOf = (appId: string) => onScreen(appId)?.full_name ?? 'this candidate'
  const advanceVerb = isFinalStage ? 'accept' : 'advance'

  // Action handlers
  async function handleAdvanceSingle(appId: string) {
    const app = onScreen(appId)
    if (!app) return
    await decide(`Couldn't ${advanceVerb} ${nameOf(appId)}.`, async () => {
      if (isFinalStage) {
        await setCandidateStatus([app], 'accepted', currentStage)
      } else {
        await advanceCandidate(app, currentStage)
      }
      analytics.advanceCandidate({ stage: currentStage, candidate_id: appId })
    })
  }

  async function handleRejectSingle(appId: string) {
    const app = onScreen(appId)
    if (!app) return
    await decide(`Couldn't reject ${nameOf(appId)}.`, async () => {
      await setCandidateStatus([app], 'rejected', currentStage)
      analytics.rejectCandidate({ stage: currentStage, candidate_id: appId })
    })
  }

  async function handleResetSingle(appId: string) {
    const app = onScreen(appId)
    if (!app) return
    await decide(`Couldn't reset ${nameOf(appId)}.`, async () => {
      try {
        await resetCandidateStageStatus(app, currentStage)
      } catch (err) {
        // The other 409 is that someone else has changed them.
        if (!(err instanceof ApiError && err.status === 409 && err.message.includes('withdrawn'))) throw err
        // They withdrew after this roster loaded; it leaves out anyone who had.
        if (window.confirm(`${nameOf(appId)} has withdrawn. Bring them back as undecided in this round?`)) {
          await resetCandidateStageStatus(app, currentStage, true)
        }
      }
    })
  }

  /** How many moved, which is fewer than asked if some had changed or withdrawn since. */
  async function advanceMany(apps: SeenCandidate[]): Promise<number> {
    if (isFinalStage) return setCandidateStatus(apps, 'accepted', currentStage)
    if (nextCohortStage) return batchAdvanceStage(apps, currentStage, nextCohortStage)
    return 0
  }

  async function handleBatchNotify() {
    if (!cycle) return
    const selected = (group: typeof candidates) =>
      group.map((c) => c.application.id).filter((id) => selectedAppIds.has(id))
    const advancingAppIds = selected(decisionGroups.advancing)
    const rejectedAppIds = selected(decisionGroups.rejected)
    const decided = advancingAppIds.length + rejectedAppIds.length
    const undecided = selectedAppIds.size - decided
    if (decided === 0) {
      alert('None of the selected candidates has a decision in this round yet, so there is nothing to email.')
      return
    }
    const question = `Email ${decided} selected candidate${decided === 1 ? '' : 's'} this round's decision? Anyone already emailed it is skipped.`
    const corrected = [...decisionGroups.advancing, ...decisionGroups.rejected].filter(
      (c) => c.told_decision && selectedAppIds.has(c.application.id),
    ).length
    const lines = [
      question,
      undecided > 0 && `${undecided} with no decision yet will not be emailed.`,
      correctionNotice(corrected),
    ]
    if (!window.confirm(lines.filter(Boolean).join('\n\n'))) return
    setBusy(true)
    try {
      const result = await sendRoundEmails({
        cycleId: cycle.id,
        stage: currentStage,
        advancingAppIds,
        rejectedAppIds,
        skipAlreadyNotified: true,
      })
      alert(sendSummary(result).join('\n'))
      setSelectedAppIds(new Set())
      await refreshAfterDecision()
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

  function toggleSelectAll() {
    setSelectedAppIds(selectAll === 'all' ? new Set() : new Set(visibleIds))
  }

  /** Names for the confirm dialog, in roster order. */
  const pendingNames = useMemo(
    () =>
      filteredCandidates
        .filter((c) => selectedAppIds.has(c.application.id))
        .map((c) => c.application.full_name),
    [filteredCandidates, selectedAppIds],
  )
  const pendingFlaggedNames = useMemo(
    () =>
      filteredCandidates
        .filter((c) => c.flagged && selectedAppIds.has(c.application.id))
        .map((c) => c.application.full_name),
    [filteredCandidates, selectedAppIds],
  )

  /** Flag or unflag for this round (#165). Only the roster changes, so only it reloads. */
  async function handleToggleFlag(appId: string, flagged: boolean) {
    setBusy(true)
    setActionError(null)
    try {
      await setCandidateFlag(appId, currentStage, flagged)
      await refetch()
    } catch (err) {
      setActionError(
        `Couldn't ${flagged ? 'flag' : 'unflag'} ${nameOf(appId)}. ${err instanceof Error ? err.message : 'Something went wrong.'}`,
      )
    } finally {
      setBusy(false)
    }
  }

  async function confirmPendingBatch() {
    const action = pendingBatch
    const ids = Array.from(selectedAppIds)
    if (!action || ids.length === 0) return
    const apps = ids.flatMap((id) => onScreen(id) ?? [])
    const verb = action === 'reject' ? 'reject' : advanceVerb
    let changed = 0
    const done = await decide(`Couldn't ${verb} the selected candidates.`, async () => {
      if (action === 'reject') {
        changed = await setCandidateStatus(apps, 'rejected', currentStage)
      } else {
        changed = await advanceMany(apps)
        analytics.batchAdvance({ stage: currentStage, count: changed })
      }
    })
    // On failure the dialog stays, with the reason and the selection intact.
    if (!done) return
    setSelectedAppIds(new Set())
    setPendingBatch(null)
    const skipped = ids.length - changed
    if (skipped > 0) {
      setActionError(
        `${changed} of ${ids.length} ${action === 'reject' ? 'rejected' : isFinalStage ? 'accepted' : 'advanced'}. The other ${skipped} had been changed by someone else or withdrawn, so nothing changed for them. Check them below.`,
      )
    }
  }

  function openBatch(action: 'advance' | 'reject') {
    setActionError(null)
    setPendingBatch(action)
  }

  function closeBatch() {
    setActionError(null)
    setPendingBatch(null)
  }

  function toggleSelectApp(id: string, e: React.MouseEvent) {
    e.stopPropagation()
    const next = new Set(selectedAppIds)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setSelectedAppIds(next)
  }

  const rosterFailed = failedLoads([rosterLoad]).length > 0
  const missing = failedLoads<{ data: unknown; isError: boolean; refetch: () => unknown }>([
    adjustedLoad,
    finalRoundAdjustedLoad,
    votesLoad,
    makeupLoad,
  ])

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

      {actionError && !pendingBatch && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-danger/30 bg-danger-bg px-4 py-2.5 text-sm font-medium text-danger-fg"
        >
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="shrink-0 font-semibold underline underline-offset-2"
          >
            Dismiss
          </button>
        </div>
      )}

      {missing.length > 0 && !rosterFailed && (
        <LoadWarning onRetry={() => missing.forEach((load) => void load.refetch())}>
          Some scores, votes or make-up badges didn’t load, so they may be missing below.
        </LoadWarning>
      )}

      {rosterFailed ? (
        <Card>
          <LoadError title="Couldn't load the candidates" onRetry={() => void refetch()} />
        </Card>
      ) : (
      /* Main Interface: 3-column when the right rail (headshot and/or numbers) is open, 2-column when collapsed */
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
          selectAllState={selectAll}
          onToggleSelectAll={toggleSelectAll}
          onClearSelection={() => setSelectedAppIds(new Set())}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          cohortFilter={cohortFilter}
          onCohortFilterChange={setCohortFilter}
          cohortCounts={cohortCounts}
          ranks={ranks}
          makeupAppIds={makeupAppIds}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
          currentStage={currentStage}
          isFinalStage={isFinalStage}
          onBatchAdvance={() => openBatch('advance')}
          onBatchReject={() => openBatch('reject')}
          onBatchNotify={handleBatchNotify}
          loading={loading}
          busy={busy}
        />

        {/* Middle Column: Rendered Candidate Dossier */}
        <DeliberationDossier
          activeCandidate={activeCandidate}
          isMakeup={!!activeCandidate && makeupAppIds.has(activeCandidate.application.id)}
          currentStage={currentStage}
          nextCohortStage={nextCohortStage}
          isFinalStage={isFinalStage}
          votesByApp={votesByApp}
          adjustedByApp={adjustedByApp}
          adjustedFinalRoundByApp={adjustedFinalRoundByApp}
          activeDetail={activeDetail}
          detailLoading={detailLoading}
          detailFailed={failedLoads([detailLoad]).length > 0}
          onRetryDetail={() => void detailLoad.refetch()}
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
          onToggleFlag={handleToggleFlag}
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
                  cohortCounts={cohortCounts}
                  filtersActive={searchQuery.trim() !== '' || statusFilter !== 'all'}
                  isFinalStage={isFinalStage}
                  nextCohortStage={nextCohortStage}
                  onClose={toggleStats}
                />
              </div>
            )}
          </div>
        )}
      </div>
      )}

      <BatchDecisionModal
        action={pendingBatch}
        names={pendingNames}
        flaggedNames={pendingFlaggedNames}
        isFinalStage={isFinalStage}
        error={actionError}
        onClose={closeBatch}
        onConfirm={confirmPendingBatch}
        busy={busy}
      />
    </div>
  )
}

