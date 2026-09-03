import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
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
import { getAdjustedScores } from '../api/scoring'
import { useCycle } from '../context/CycleContext'
import type { GradeCohort, Stage } from '../types'
import {
  COHORT_STAGES,
  GRADE_COHORT_LABELS,
  ROUND_CONFIG,
  STAGE_LABELS,
  deriveGradeCohort,
} from '../types'
import { useAsync } from '../components/useAsync'
import {
  Avatar,
  Button,
  Card,
  EmptyState,
  RatingStars,
  Spinner,
  formatDate,
} from '../components/ui'
import { CheckIcon, XIcon } from '../components/icons'
import { WordCloud } from '../components/WordCloud'
import { extractKeywords, type WordFrequency } from '../lib/wordCloud'
import { analytics } from '../lib/analytics'

type StatusFilter = 'all' | 'undecided' | 'advancing' | 'rejected'
type CohortFilter = GradeCohort | 'all'

type DeliberationReview = DeliberationCandidateDetail['reviews'][number]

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
  const [searchParams, setSearchParams] = useSearchParams()

  const activeStageParam = searchParams.get('stage') as Stage | null
  const defaultStage = cycle ? toCohortStage(cycle.current_stage) : 'application'
  const currentStage: Stage = toCohortStage(activeStageParam || defaultStage)

  const { data: stageData, loading, refetch } = useAsync(
    () => (cycle ? getStageDeliberationData(cycle.id, currentStage) : Promise.resolve(null)),
    [cycle?.id, currentStage],
  )

  // Fetch bias-adjusted scores for candidates in the current deliberation stage
  const { data: adjustedRows } = useAsync(
    () => {
      if (!cycle) return Promise.resolve([])
      if (currentStage === 'group_showcase') {
        return Promise.all([
          getAdjustedScores(cycle.id, 'group_showcase'),
          getAdjustedScores(cycle.id, 'final_round'),
        ]).then(([a, b]) => [...a, ...b])
      }
      return getAdjustedScores(cycle.id, currentStage)
    },
    [cycle?.id, currentStage],
  )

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
  const [selectedAppIds, setSelectedAppIds] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [cutoffCount, setCutoffCount] = useState<number>(10)
  const [showCutoffModal, setShowCutoffModal] = useState(false)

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
        const cohort = deriveGradeCohort(c.application.standing, c.application.grad_year)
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
          (c.application.stage !== currentStage ||
            c.application.status === 'accepted' ||
            c.application.status === 'advanced')
        if (!isAdv) return false
      }
      if (statusFilter === 'rejected' && c.application.status !== 'rejected') return false

      if (!q) return true
      return (
        c.application.full_name.toLowerCase().includes(q) ||
        c.application.email.toLowerCase().includes(q) ||
        c.application.major.toLowerCase().includes(q)
      )
    })
  }, [candidates, searchQuery, cohortFilter, statusFilter, currentStage])

  // Selected candidate detail
  const activeCandidate = useMemo(
    () => candidates.find((c) => c.application.id === selectedId) ?? null,
    [candidates, selectedId],
  )

  // Reviews, essay responses, and the signed resume link are loaded lazily per
  // candidate (the roster stays lightweight), and cached by application id so
  // arrowing back to a candidate doesn't refetch.
  const [detailCache, setDetailCache] = useState<Map<string, DeliberationCandidateDetail>>(
    new Map(),
  )
  const [detailLoading, setDetailLoading] = useState(false)
  const [selectedTerm, setSelectedTerm] = useState<WordFrequency | null>(null)
  const activeDetail = selectedId ? detailCache.get(selectedId) ?? null : null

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
    for (const [id, detail] of detailCache) {
      if (id === selectedId) continue
      const texts = noteTextsFrom(reviewsForStage(detail, currentStage))
      if (texts.length) docs.push(texts)
    }
    return docs
  }, [detailCache, selectedId, currentStage])

  // Extract descriptive keywords (TF-IDF weighted, with phrases) from member notes
  const candidateKeywords = useMemo(() => {
    const texts = noteTextsFrom(stageReviews)
    if (texts.length === 0) return []
    return extractKeywords(texts, { corpus, pos: true, sentiment: true })
  }, [stageReviews, corpus])

  // Reviews optionally filtered by the selected keyword's surface forms
  const displayedReviews = useMemo(() => {
    if (!selectedTerm) return stageReviews
    const forms = selectedTerm.surfaceForms.map((f) => f.toLowerCase())
    return stageReviews.filter((r) =>
      Object.values(r.note_fields ?? {}).some((text) => {
        const lower = text?.toLowerCase() ?? ''
        return forms.some((f) => lower.includes(f))
      }),
    )
  }, [stageReviews, selectedTerm])

  useEffect(() => {
    if (!selectedId || detailCache.has(selectedId)) return
    let cancelled = false
    setDetailLoading(true)
    getCandidateDeliberationDetail(selectedId)
      .then((detail) => {
        if (cancelled) return
        setDetailCache((prev) => new Map(prev).set(selectedId, detail))
      })
      .catch(() => {
        // Leave uncached; the panel renders its empty states.
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [selectedId, detailCache])

  // Keyboard navigation for meeting walkthrough
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (['input', 'textarea'].includes((e.target as HTMLElement)?.tagName?.toLowerCase())) {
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

  // Metric summaries
  const metrics = useMemo(() => {
    let advancing = 0
    let rejected = 0
    let undecided = 0

    for (const c of candidates) {
      if (c.application.status === 'rejected') {
        rejected++
      } else if (
        c.application.status === 'accepted' ||
        c.application.stage !== currentStage ||
        c.application.status === 'advanced'
      ) {
        advancing++
      } else {
        undecided++
      }
    }

    return {
      total: candidates.length,
      advancing,
      rejected,
      undecided,
      targetClassSize: stageData?.targetClassSize ?? 12,
    }
  }, [candidates, currentStage, stageData])

  function handleStageChange(newStage: Stage) {
    setSearchParams({ stage: newStage })
    setSelectedAppIds(new Set())
    setSelectedId(null)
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

  function toggleSelectApp(id: string, e: React.MouseEvent) {
    e.stopPropagation()
    const next = new Set(selectedAppIds)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setSelectedAppIds(next)
  }

  return (
    <div className="flex h-[calc(100vh-7.5rem)] flex-col space-y-4">
      {/* Top Header Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-4 border border-slate-200/80 bg-white px-6 py-4 rounded-2xl shadow-sm">
        <div className="flex flex-wrap items-center gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="font-display text-xl font-bold tracking-tight text-slate-900">
                Deliberation Room
              </h1>
            </div>
            <p className="text-xs text-slate-500">
              Live ranking, candidate review calibration, and batch cohort advancement
            </p>
          </div>
        </div>

        {/* Stage Selector Tabs */}
        <div className="flex items-center rounded-xl bg-slate-100 p-1 border border-slate-200/60">
          <button
            onClick={() => handleStageChange('application')}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
              currentStage === 'application'
                ? 'bg-bruin-800 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            1. Application Review
          </button>
          <button
            onClick={() => handleStageChange('coffee_chat')}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
              currentStage === 'coffee_chat'
                ? 'bg-bruin-800 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            2. Coffee Chats
          </button>
          <button
            onClick={() => handleStageChange('group_showcase')}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
              currentStage === 'group_showcase'
                ? 'bg-bruin-800 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            3. Showcase & Final Round
          </button>
        </div>
      </div>

      {/* Metrics Bar */}
      <div className="grid shrink-0 grid-cols-2 gap-3 sm:grid-cols-4">
        <MetricCard label="Total In Stage" value={metrics.total} />
        <MetricCard
          label={isFinalStage ? 'Accepted / Selected' : 'Advancing'}
          value={metrics.advancing}
          subtext={
            isFinalStage ? `Target class: ${metrics.targetClassSize}` : nextCohortStage ? `Moving to ${STAGE_LABELS[nextCohortStage]}` : undefined
          }
          tone="success"
        />
        <MetricCard
          label="Not Selected"
          value={metrics.rejected}
          tone="danger"
        />
        <MetricCard
          label="Undecided / Remaining"
          value={metrics.undecided}
          tone="warn"
        />
      </div>

      {/* Main Split Interface */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[420px_1fr]">
        {/* Left Column: Filterable Candidate Leaderboard */}
        <Card className="flex flex-col overflow-hidden">
          {/* Filter Bar */}
          <div className="border-b border-slate-200 bg-slate-50/70 p-3 space-y-2.5">
            <input
              type="search"
              placeholder="Search candidate name, email, or major…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs outline-none focus:border-bruin-500"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <select
                  value={cohortFilter}
                  onChange={(e) => setCohortFilter(e.target.value as CohortFilter)}
                  className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs outline-none focus:border-bruin-500 shadow-xs"
                >
                  <option value="all">All cohorts</option>
                  <option value="freshman">Freshman</option>
                  <option value="sophomore">Sophomore</option>
                  <option value="junior">Junior</option>
                  <option value="junior_transfer">Junior Transfer</option>
                  <option value="senior">Senior</option>
                </select>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
                  className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs outline-none focus:border-bruin-500 shadow-xs"
                >
                  <option value="all">All decisions</option>
                  <option value="undecided">Undecided</option>
                  <option value="advancing">{isFinalStage ? 'Accepted' : 'Advancing'}</option>
                  <option value="rejected">Not Selected</option>
                </select>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setShowCutoffModal(true)}
                className="text-[11px] py-1"
              >
                ⚡ Advance Top N
              </Button>
            </div>

            {/* Batch Selection Action Bar */}
            {selectedAppIds.size > 0 && (
              <div className="flex items-center justify-between rounded-lg bg-bruin-50 px-3 py-1.5 text-xs">
                <span className="font-semibold text-bruin-800">
                  {selectedAppIds.size} selected
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    variant="gold"
                    size="sm"
                    className="py-0.5 px-2 text-xs"
                    onClick={handleBatchAdvance}
                    disabled={busy}
                  >
                    {isFinalStage ? 'Accept' : 'Advance'}
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    className="py-0.5 px-2 text-xs"
                    onClick={handleBatchReject}
                    disabled={busy}
                  >
                    Reject
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="py-0.5 px-2 text-xs"
                    onClick={handleBatchNotify}
                    disabled={busy}
                  >
                    Notify Candidates
                  </Button>
                  <button
                    onClick={() => setSelectedAppIds(new Set())}
                    className="text-slate-500 hover:text-slate-800 ml-1 text-xs"
                  >
                    Clear
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Candidates List */}
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
            {loading ? (
              <div className="py-12">
                <Spinner label="Loading deliberation roster…" />
              </div>
            ) : filteredCandidates.length === 0 ? (
              <EmptyState
                title="No candidates match"
                hint="Try resetting your search query or cohort/decision filters."
              />
            ) : (
              filteredCandidates.map((c) => {
                const isSelected = c.application.id === selectedId
                const isChecked = selectedAppIds.has(c.application.id)
                const isAdvancing =
                  c.application.status !== 'rejected' &&
                  (c.application.status === 'accepted' ||
                    c.application.status === 'advanced' ||
                    c.application.stage !== currentStage)
                const isRejected = c.application.status === 'rejected'

                return (
                  <div
                    key={c.application.id}
                    onClick={() => setSelectedId(c.application.id)}
                    className={`group relative flex cursor-pointer items-start gap-3 p-3.5 transition ${
                      isSelected
                        ? 'bg-bruin-50 ring-1 ring-inset ring-bruin-300/70'
                        : 'hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={(e) => toggleSelectApp(c.application.id, e as any)}
                      onClick={(e) => e.stopPropagation()}
                      className="mt-1 h-3.5 w-3.5 rounded border-slate-300 text-bruin-600 focus:ring-bruin-500"
                    />

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate font-semibold text-sm text-slate-900">
                          {c.application.full_name}
                        </span>
                      </div>

                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                        <span>
                          {GRADE_COHORT_LABELS[deriveGradeCohort(c.application.standing, c.application.grad_year)]}
                        </span>
                        <span>·</span>
                        <span className="truncate">{c.application.major}</span>
                      </div>

                      {/* Status / Decision tag */}
                      <div className="mt-2 flex items-center gap-2">
                        {isAdvancing ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-success-bg px-2 py-0.5 text-[11px] font-semibold text-success-fg">
                            <CheckIcon /> {isFinalStage ? 'Accepted' : 'Advancing'}
                          </span>
                        ) : isRejected ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-danger-bg px-2 py-0.5 text-[11px] font-semibold text-danger-fg">
                            <XIcon /> Not Selected
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                            Undecided
                          </span>
                        )}
                        {c.application.decision_notified_at && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700">
                            ✉️ Notified
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })
            )}
          </div>
        </Card>

        {/* Right Column: Candidate Deep Dive Dossier */}
        <Card className="flex flex-col overflow-hidden">
          {activeCandidate ? (
            <div className="flex h-full flex-col overflow-y-auto">
              {/* Dossier Header */}
              <div className="sticky top-0 z-10 border-b border-slate-200 bg-white px-6 py-4 shadow-xs">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <Avatar
                      name={activeCandidate.application.full_name}
                      size="md"
                      headshotUrl={activeCandidate.application.headshot_url}
                    />
                    <div>
                      <h2 className="font-display text-xl font-bold text-bruin-900">
                        {activeCandidate.application.full_name}
                      </h2>
                      <p className="text-xs text-slate-500">
                        {[
                          activeCandidate.application.major,
                          `Class of ${activeCandidate.application.grad_year}`,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                      <p className="text-xs text-slate-400">{activeCandidate.application.email}</p>
                    </div>
                  </div>

                  {/* Decision Controls */}
                  <div className="flex items-center gap-2">
                    <Button
                      variant="gold"
                      size="sm"
                      onClick={() => handleAdvanceSingle(activeCandidate.application.id)}
                      disabled={busy}
                    >
                      {isFinalStage ? (
                        <>
                          <CheckIcon /> Accept into TBG
                        </>
                      ) : (
                        `Advance to ${STAGE_LABELS[nextCohortStage ?? 'decision']}`
                      )}
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => handleRejectSingle(activeCandidate.application.id)}
                      disabled={busy}
                    >
                      <XIcon /> Reject
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => handleResetSingle(activeCandidate.application.id)}
                      disabled={busy}
                    >
                      Reset
                    </Button>
                  </div>
                </div>
              </div>

              {/* Dossier Content Body */}
              <div className="space-y-6 p-6">
                {/* 1. Evaluation & Consensus Summary */}
                <section>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Consensus Review Feedback
                  </h3>
                  
                  {currentStage === 'application' ? (
                    <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-4">
                      {/* Section 1: Application Review (Pairwise Comparisons) */}
                      <div>
                        <div className="text-xs font-bold uppercase tracking-wider text-slate-600 mb-2">
                          Application Review (Pairwise Comparisons)
                        </div>
                        {activeCandidate.ranking ? (
                          <div className="grid grid-cols-3 gap-3">
                            <div>
                              <div className="tabular text-2xl font-bold text-bruin-900">
                                {(activeCandidate.ranking.score * 100).toFixed(1)}
                              </div>
                              <div className="text-[11px] font-semibold text-slate-500 uppercase">
                                BT Strength
                              </div>
                            </div>
                            <div>
                              <div className="tabular text-2xl font-bold text-slate-800">
                                {activeCandidate.ranking.wins} - {activeCandidate.ranking.losses}
                              </div>
                              <div className="text-[11px] font-semibold text-slate-500 uppercase">
                                Win - Loss Record
                              </div>
                            </div>
                            <div>
                              <div className="tabular text-2xl font-bold text-slate-800">
                                {activeCandidate.ranking.comparison_count}
                              </div>
                              <div className="text-[11px] font-semibold text-slate-500 uppercase">
                                Comparisons
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div className="grid grid-cols-3 gap-3">
                            <div>
                              <div className="tabular text-2xl font-bold text-slate-400">N/A</div>
                              <div className="text-[11px] font-semibold text-slate-400 uppercase">
                                BT Strength
                              </div>
                            </div>
                            <div>
                              <div className="tabular text-2xl font-bold text-slate-400">N/A</div>
                              <div className="text-[11px] font-semibold text-slate-400 uppercase">
                                Win - Loss Record
                              </div>
                            </div>
                            <div>
                              <div className="tabular text-2xl font-bold text-slate-400">N/A</div>
                              <div className="text-[11px] font-semibold text-slate-400 uppercase">
                                Comparisons
                              </div>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Gray dividing line */}
                      <div className="border-t border-slate-200 pt-3">
                        <div className="text-xs font-bold uppercase tracking-wider text-bruin-800 mb-2">
                          Deliberation Voting
                        </div>
                        {(() => {
                          const voteData = delibByApp.get(activeCandidate.application.id)
                          const hasMean = voteData?.raw_mean !== null && voteData?.raw_mean !== undefined
                          const hasAdj = hasMean && voteData?.adjusted_mean !== null && voteData?.adjusted_mean !== undefined
                          const hasCount = voteData && voteData.n_reviews > 0
                          return (
                            <div className="grid grid-cols-3 gap-3">
                              <div>
                                <div className="flex items-center gap-2">
                                  <span
                                    className={`tabular text-2xl font-bold ${
                                      hasMean ? 'text-emerald-600' : 'text-slate-400'
                                    }`}
                                  >
                                    {hasMean ? voteData.raw_mean!.toFixed(2) : 'N/A'}
                                  </span>
                                  {hasMean && <RatingStars value={voteData.raw_mean!} />}
                                </div>
                                <div className={`text-[11px] font-semibold uppercase ${hasMean ? 'text-slate-500' : 'text-slate-400'}`}>
                                  Consensus Mean
                                </div>
                              </div>
                              <div>
                                <div
                                  className={`tabular text-2xl font-bold ${
                                    hasAdj ? 'text-bruin-800' : 'text-slate-400'
                                  }`}
                                >
                                  {hasAdj ? voteData.adjusted_mean!.toFixed(2) : 'N/A'}
                                </div>
                                <div className={`text-[11px] font-semibold uppercase ${hasAdj ? 'text-slate-500' : 'text-slate-400'}`}>
                                  Bias-Adjusted
                                </div>
                              </div>
                              <div>
                                <div
                                  className={`tabular text-xl font-semibold ${
                                    hasCount ? 'text-slate-800' : 'text-slate-400'
                                  }`}
                                >
                                  {hasCount ? `${voteData.n_reviews} completed` : 'N/A'}
                                </div>
                                <div className={`text-[11px] font-semibold uppercase ${hasCount ? 'text-slate-500' : 'text-slate-400'}`}>
                                  Votes Cast
                                </div>
                              </div>
                            </div>
                          )
                        })()}
                      </div>
                    </div>
                  ) : (() => {
                    const roundAdj = adjustedByApp.get(activeCandidate.application.id)
                    const roundMean = roundAdj?.raw_mean ?? activeCandidate.meanScore
                    const roundCount = roundAdj?.n_reviews ?? activeCandidate.reviewsCount
                    const hasRoundMean = roundMean !== null && roundMean !== undefined
                    const hasRoundAdj = hasRoundMean && roundAdj?.adjusted_mean !== null && roundAdj?.adjusted_mean !== undefined
                    const hasRoundCount = roundCount > 0

                    const voteData = delibByApp.get(activeCandidate.application.id)
                    const hasVoteMean = voteData?.raw_mean !== null && voteData?.raw_mean !== undefined
                    const hasVoteAdj = hasVoteMean && voteData?.adjusted_mean !== null && voteData?.adjusted_mean !== undefined
                    const hasVoteCount = voteData && voteData.n_reviews > 0

                    return (
                      <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-4">
                        {/* Section 1: Round Grading */}
                        <div>
                          <div className="text-xs font-bold uppercase tracking-wider text-slate-600 mb-2">
                            {currentStage === 'group_showcase' ? 'Showcase & Final Round Grading' : `${STAGE_LABELS[currentStage]} Grading`}
                          </div>
                          <div className="grid grid-cols-3 gap-3">
                            <div>
                              <div className="flex items-center gap-2">
                                <span
                                  className={`tabular text-2xl font-bold ${
                                    hasRoundMean ? 'text-emerald-600' : 'text-slate-400'
                                  }`}
                                >
                                  {hasRoundMean ? roundMean.toFixed(2) : 'N/A'}
                                </span>
                                {hasRoundMean && <RatingStars value={roundMean} />}
                              </div>
                              <div className={`text-[11px] font-semibold uppercase ${hasRoundMean ? 'text-slate-500' : 'text-slate-400'}`}>
                                Consensus Mean
                              </div>
                            </div>
                            <div>
                              <div
                                className={`tabular text-2xl font-bold ${
                                  hasRoundAdj ? 'text-bruin-800' : 'text-slate-400'
                                }`}
                              >
                                {hasRoundAdj ? roundAdj.adjusted_mean!.toFixed(2) : 'N/A'}
                              </div>
                              <div className={`text-[11px] font-semibold uppercase ${hasRoundAdj ? 'text-slate-500' : 'text-slate-400'}`}>
                                Bias-Adjusted
                              </div>
                            </div>
                            <div>
                              <div
                                className={`tabular text-xl font-semibold ${
                                  hasRoundCount ? 'text-slate-800' : 'text-slate-400'
                                }`}
                              >
                                {hasRoundCount ? `${roundCount} completed` : 'N/A'}
                              </div>
                              <div className={`text-[11px] font-semibold uppercase ${hasRoundCount ? 'text-slate-500' : 'text-slate-400'}`}>
                                Reviews Submitted
                              </div>
                            </div>
                          </div>
                        </div>

                        {/* Gray dividing line */}
                        <div className="border-t border-slate-200 pt-3">
                          {/* Section 2: Deliberation Voting */}
                          <div className="text-xs font-bold uppercase tracking-wider text-bruin-800 mb-2">
                            Deliberation Voting
                          </div>
                          <div className="grid grid-cols-3 gap-3">
                            <div>
                              <div className="flex items-center gap-2">
                                <span
                                  className={`tabular text-2xl font-bold ${
                                    hasVoteMean ? 'text-emerald-600' : 'text-slate-400'
                                  }`}
                                >
                                  {hasVoteMean ? voteData.raw_mean!.toFixed(2) : 'N/A'}
                                </span>
                                {hasVoteMean && <RatingStars value={voteData.raw_mean!} />}
                              </div>
                              <div className={`text-[11px] font-semibold uppercase ${hasVoteMean ? 'text-slate-500' : 'text-slate-400'}`}>
                                Consensus Mean
                              </div>
                            </div>
                            <div>
                              <div
                                className={`tabular text-2xl font-bold ${
                                  hasVoteAdj ? 'text-bruin-800' : 'text-slate-400'
                                }`}
                              >
                                {hasVoteAdj ? voteData.adjusted_mean!.toFixed(2) : 'N/A'}
                              </div>
                              <div className={`text-[11px] font-semibold uppercase ${hasVoteAdj ? 'text-slate-500' : 'text-slate-400'}`}>
                                Bias-Adjusted
                              </div>
                            </div>
                            <div>
                              <div
                                className={`tabular text-xl font-semibold ${
                                  hasVoteCount ? 'text-slate-800' : 'text-slate-400'
                                }`}
                              >
                                {hasVoteCount ? `${voteData.n_reviews} completed` : 'N/A'}
                              </div>
                              <div className={`text-[11px] font-semibold uppercase ${hasVoteCount ? 'text-slate-500' : 'text-slate-400'}`}>
                                Votes Cast
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    )
                  })()}

                  {/* Application-Stage Reviewer Feedback Cards */}
                  {currentStage === 'application' && activeDetail && stageReviews.length > 0 && (
                    <div className="mt-4 space-y-3">
                      {stageReviews.map((rev) => (
                        <div
                          key={rev.id}
                          className="rounded-lg border border-slate-200 bg-white p-4 shadow-2xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                            <div className="flex items-center gap-2">
                              <Avatar name={rev.reviewer_name ?? 'R'} size="sm" />
                              <span className="font-semibold text-sm text-slate-800">
                                {rev.reviewer_name}
                              </span>
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                                {STAGE_LABELS[rev.stage]}
                              </span>
                            </div>
                            {rev.submitted_at ? (
                              <span className="text-xs text-slate-400">
                                Submitted {formatDate(rev.submitted_at)}
                              </span>
                            ) : (
                              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-700">
                                Draft
                              </span>
                            )}
                          </div>

                          {/* Category Scores */}
                          <div className="mt-2.5 flex flex-wrap gap-1.5">
                            {ROUND_CONFIG[rev.stage]?.categories.map((cat) => (
                              <span
                                key={cat.id}
                                className="rounded bg-bruin-50 px-2 py-0.5 text-xs font-semibold text-bruin-800"
                              >
                                {cat.label}: {rev.scores[cat.id] ?? '—'}
                              </span>
                            ))}
                          </div>

                          {/* Qualitative Notes */}
                          {ROUND_CONFIG[rev.stage]?.noteFields.map((field) => {
                            const text = rev.note_fields[field.id]
                            if (!text) return null
                            return (
                              <div key={field.id} className="mt-2.5 rounded bg-slate-50 p-2.5">
                                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                                  {field.label}
                                </div>
                                <p className="mt-1 text-xs text-slate-700 leading-relaxed whitespace-pre-wrap">
                                  {text}
                                </p>
                              </div>
                            )
                          })}
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* 2. Stage-Specific Lower Panel: Written Responses (Application) vs Word Cloud & Member Notes (Coffee Chats & Beyond) */}
                {currentStage === 'application' ? (
                  <section className="border-t border-slate-200 pt-5">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                      Application Essay Responses
                    </h3>
                    {!activeDetail && detailLoading ? (
                      <div className="mt-3 flex items-center gap-2 text-xs text-slate-400">
                        <Spinner label="Loading responses" />
                      </div>
                    ) : activeDetail && activeDetail.responses.length > 0 ? (
                      <div className="mt-3 space-y-4">
                        {activeDetail.responses.map((resp, i) => (
                          <div key={resp.prompt_id || i} className="rounded-lg border border-slate-200 bg-white p-4">
                            <h4 className="font-semibold text-xs text-slate-700">
                              {resp.prompt}
                            </h4>
                            <p className="mt-2 text-xs text-slate-800 leading-relaxed whitespace-pre-wrap">
                              {resp.answer || <span className="italic text-slate-400">No response provided</span>}
                            </p>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="mt-2 text-xs text-slate-500 italic">No responses recorded.</p>
                    )}
                  </section>
                ) : (
                  <section className="border-t border-slate-200 pt-5 space-y-5">
                    {/* Word Cloud of Member Notes */}
                    <WordCloud
                      words={candidateKeywords}
                      selectedWord={selectedTerm}
                      onSelectWord={setSelectedTerm}
                    />

                    {/* Member Notes & Feedback for this Stage */}
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                          {STAGE_LABELS[currentStage]} Member Notes & Feedback
                        </h3>
                        {stageReviews.length > 0 && (
                          <span className="text-xs text-slate-500 tabular">
                            {displayedReviews.length} of {stageReviews.length} review{stageReviews.length === 1 ? '' : 's'}
                            {selectedTerm ? ` matching "${selectedTerm.word}"` : ''}
                          </span>
                        )}
                      </div>

                      {!activeDetail && detailLoading ? (
                        <div className="py-6">
                          <Spinner label="Loading member notes…" />
                        </div>
                      ) : displayedReviews.length > 0 ? (
                        <div className="space-y-3">
                          {displayedReviews.map((rev) => (
                            <div
                              key={rev.id}
                              className="rounded-lg border border-slate-200 bg-white p-4 shadow-2xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                                <div className="flex items-center gap-2">
                                  <Avatar name={rev.reviewer_name ?? 'R'} size="sm" />
                                  <span className="font-semibold text-sm text-slate-800">
                                    {rev.reviewer_name}
                                  </span>
                                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                                    {STAGE_LABELS[rev.stage]}
                                  </span>
                                </div>
                                {rev.submitted_at ? (
                                  <span className="text-xs text-slate-400">
                                    Submitted {formatDate(rev.submitted_at)}
                                  </span>
                                ) : (
                                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-700">
                                    Draft
                                  </span>
                                )}
                              </div>

                              {/* Category Scores */}
                              <div className="mt-2.5 flex flex-wrap gap-1.5">
                                {ROUND_CONFIG[rev.stage]?.categories.map((cat) => (
                                  <span
                                    key={cat.id}
                                    className="rounded bg-bruin-50 px-2 py-0.5 text-xs font-semibold text-bruin-800"
                                  >
                                    {cat.label}: {rev.scores[cat.id] ?? '—'}
                                  </span>
                                ))}
                              </div>

                              {/* Qualitative Notes with Keyword Highlighting */}
                              {ROUND_CONFIG[rev.stage]?.noteFields.map((field) => {
                                const text = rev.note_fields[field.id]
                                if (!text) return null
                                return (
                                  <div key={field.id} className="mt-2.5 rounded bg-slate-50 p-2.5">
                                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                                      {field.label}
                                    </div>
                                    <p className="mt-1 text-xs text-slate-700 leading-relaxed whitespace-pre-wrap">
                                      <HighlightedText text={text} terms={selectedTerm?.surfaceForms ?? null} />
                                    </p>
                                  </div>
                                )
                              })}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/50 p-6 text-center">
                          <p className="text-xs text-slate-400 italic">
                            {selectedTerm
                              ? `No member notes containing "${selectedTerm.word}" found.`
                              : `No member notes recorded yet for ${STAGE_LABELS[currentStage]}.`}
                          </p>
                          {selectedTerm && (
                            <button
                              onClick={() => setSelectedTerm(null)}
                              className="mt-2 text-xs font-medium text-bruin-600 hover:underline cursor-pointer"
                            >
                              Clear keyword filter
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </section>
                )}
              </div>
            </div>
          ) : (
            <div className="flex h-full items-center justify-center p-8">
              <EmptyState
                title="Select a candidate"
                hint="Click on any applicant from the roster on the left to view their feedback and application dossier."
              />
            </div>
          )}
        </Card>
      </div>

      {/* Cutoff Advance Modal */}
      {showCutoffModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <Card className="w-full max-w-md p-6 shadow-xl space-y-4">
            <h3 className="font-display text-lg font-bold text-bruin-900">
              ⚡ Advance Top Ranked Candidates
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              Batch-advance the top candidates in the currently filtered view based on their ranking
              order.
            </p>
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700">
                Number of top candidates to advance:
              </label>
              <input
                type="number"
                min={1}
                max={filteredCandidates.length || 1}
                value={cutoffCount}
                onChange={(e) => setCutoffCount(Math.max(1, Number(e.target.value)))}
                className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm outline-none focus:border-bruin-500 tabular"
              />
              <p className="text-[11px] text-slate-400">
                Available in view: {filteredCandidates.length} candidates
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setShowCutoffModal(false)}
                disabled={busy}
              >
                Cancel
              </Button>
              <Button
                variant="gold"
                size="sm"
                onClick={handleCutoffAdvance}
                disabled={busy || filteredCandidates.length === 0}
              >
                {busy ? 'Advancing…' : `Advance Top ${Math.min(cutoffCount, filteredCandidates.length)}`}
              </Button>
            </div>
          </Card>
        </div>
      )}
    </div>
  )
}

function MetricCard({
  label,
  value,
  subtext,
  tone = 'default',
}: {
  label: string
  value: number
  subtext?: string
  tone?: 'default' | 'success' | 'danger' | 'warn'
}) {
  const toneClasses = {
    default: 'text-slate-900',
    success: 'text-success-fg',
    danger: 'text-danger-fg',
    warn: 'text-warning-fg',
  }

  return (
    <Card className="px-4 py-3">
      <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
        {label}
      </div>
      <div className={`mt-1 tabular text-2xl font-bold ${toneClasses[tone]}`}>
        {value}
      </div>
      {subtext && <div className="mt-0.5 text-[11px] text-slate-400">{subtext}</div>}
    </Card>
  )
}

function HighlightedText({ text, terms }: { text: string; terms: string[] | null }) {
  if (!terms || terms.length === 0 || !text) return <>{text}</>
  // Match any surface form; longest first so phrases win over their component words.
  const lookup = new Set(terms.map((t) => t.toLowerCase()))
  const escaped = [...terms]
    .sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')
  const regex = new RegExp(`(${escaped})`, 'gi')
  const parts = text.split(regex)
  return (
    <>
      {parts.map((part, i) =>
        lookup.has(part.toLowerCase()) ? (
          <mark key={i} className="bg-gold-200 text-gold-900 font-semibold px-0.5 rounded">
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  )
}

