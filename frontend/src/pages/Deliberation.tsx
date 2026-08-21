import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  advanceCandidate,
  batchAdvanceStage,
  batchSetStatus,
  getStageDeliberationData,
  resetCandidateStageStatus,
  setCandidateStatus,
  toCohortStage,
} from '../api/deliberation'
import { useCycle } from '../context/CycleContext'
import type { ApplicantPool, Stage } from '../types'
import {
  APPLICANT_POOL_LABELS,
  COHORT_STAGES,
  GPA_TYPE_LABELS,
  ROUND_CONFIG,
  STAGE_LABELS,
  STANDING_LABELS,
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

type StatusFilter = 'all' | 'undecided' | 'advancing' | 'rejected'
type PoolFilter = ApplicantPool | 'all'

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

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [poolFilter, setPoolFilter] = useState<PoolFilter>('all')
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
      if (poolFilter !== 'all' && (c.application.pool ? c.application.pool !== poolFilter : false)) {
        return false
      }
      if (statusFilter === 'undecided' && (c.application.status !== 'in_progress' || c.application.stage !== currentStage)) {
        return false
      }
      if (statusFilter === 'advancing') {
        const isAdv = c.application.stage !== currentStage || c.application.status === 'accepted' || c.application.status === 'advanced'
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
  }, [candidates, searchQuery, poolFilter, statusFilter, currentStage])

  // Selected candidate detail
  const activeCandidate = useMemo(
    () => candidates.find((c) => c.application.id === selectedId) ?? null,
    [candidates, selectedId],
  )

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
      await refetch()
    } finally {
      setBusy(false)
    }
  }

  async function handleRejectSingle(appId: string) {
    setBusy(true)
    try {
      await setCandidateStatus(appId, 'rejected')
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
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-4 border-b border-slate-200 bg-white px-5 py-4 rounded-xl shadow-xs">
        <div className="flex flex-wrap items-center gap-4">
          <Link
            to="/rankings"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 transition hover:bg-slate-50 hover:text-slate-900"
          >
            ← Applicant Rankings
          </Link>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="font-display text-xl font-bold tracking-tight text-bruin-900">
                Deliberation Room
              </h1>
              <span className="rounded-full bg-gold-100 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-gold-800">
                Live Meeting Mode
              </span>
            </div>
            <p className="text-xs text-slate-500">
              {cycle?.name} · Stage deliberations & consensus decisioning
            </p>
          </div>
        </div>

        {/* Stage Selector Tabs */}
        <div className="flex items-center rounded-lg bg-slate-100 p-1">
          <button
            onClick={() => handleStageChange('application')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              currentStage === 'application'
                ? 'bg-white text-bruin-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            1. Application Review
          </button>
          <button
            onClick={() => handleStageChange('coffee_chat')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              currentStage === 'coffee_chat'
                ? 'bg-white text-bruin-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            2. Coffee Chats
          </button>
          <button
            onClick={() => handleStageChange('group_showcase')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              currentStage === 'group_showcase'
                ? 'bg-white text-bruin-900 shadow-xs'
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
                  value={poolFilter}
                  onChange={(e) => setPoolFilter(e.target.value as PoolFilter)}
                  className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs outline-none focus:border-bruin-500"
                >
                  <option value="all">All pools</option>
                  <option value="freshman">Freshman</option>
                  <option value="sophomore_plus">Sophomore+</option>
                </select>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
                  className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs outline-none focus:border-bruin-500"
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
                hint="Try resetting your search query or pool/decision filters."
              />
            ) : (
              filteredCandidates.map((c, index) => {
                const isSelected = c.application.id === selectedId
                const isChecked = selectedAppIds.has(c.application.id)
                const isAdvancing =
                  c.application.status === 'accepted' ||
                  c.application.status === 'advanced' ||
                  c.application.stage !== currentStage
                const isRejected = c.application.status === 'rejected'

                return (
                  <div
                    key={c.application.id}
                    onClick={() => setSelectedId(c.application.id)}
                    className={`group relative flex cursor-pointer items-start gap-3 p-3.5 transition ${
                      isSelected
                        ? 'bg-bruin-50/90 border-l-4 border-bruin-600 pl-2.5'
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

                    {/* Rank Badge */}
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-200 font-mono text-[11px] font-bold text-slate-700">
                      {c.ranking?.rank ?? index + 1}
                    </span>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate font-semibold text-sm text-slate-900">
                          {c.application.full_name}
                        </span>
                        {/* Score Indicator */}
                        {currentStage === 'application' && c.ranking ? (
                          <span className="shrink-0 font-mono text-xs font-bold text-bruin-700 bg-bruin-100/70 px-1.5 py-0.5 rounded">
                            BT: {(c.ranking.score * 100).toFixed(1)}
                          </span>
                        ) : c.meanScore !== null ? (
                          <span className="shrink-0 font-mono text-xs font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded">
                            ★ {c.meanScore.toFixed(2)}
                          </span>
                        ) : null}
                      </div>

                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                        <span>{c.application.pool ? APPLICANT_POOL_LABELS[c.application.pool] : '—'}</span>
                        <span>·</span>
                        <span className="truncate">{c.application.major}</span>
                      </div>

                      {/* Status / Decision tags */}
                      <div className="mt-2 flex items-center justify-between gap-2">
                        <div>
                          {isAdvancing ? (
                            <span className="inline-flex items-center rounded-full bg-success-bg px-2 py-0.5 text-[11px] font-semibold text-success-fg">
                              ✓ {isFinalStage ? 'Accepted' : 'Advancing'}
                            </span>
                          ) : isRejected ? (
                            <span className="inline-flex items-center rounded-full bg-danger-bg px-2 py-0.5 text-[11px] font-semibold text-danger-fg">
                              ✕ Not Selected
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                              Undecided
                            </span>
                          )}
                        </div>

                        {/* Quick Action buttons */}
                        <div className="flex items-center gap-1 opacity-90 group-hover:opacity-100">
                          {!isAdvancing && (
                            <button
                              onClick={(e) => {
                                e.stopPropagation()
                                handleAdvanceSingle(c.application.id)
                              }}
                              disabled={busy}
                              className="rounded bg-gold-400 px-2 py-1 text-[11px] font-bold text-bruin-900 hover:bg-gold-500"
                              title={isFinalStage ? 'Accept candidate' : `Advance to next round`}
                            >
                              {isFinalStage ? 'Accept' : 'Advance'}
                            </button>
                          )}
                          {!isRejected && (
                            <button
                              onClick={(e) => {
                                e.stopPropagation()
                                handleRejectSingle(c.application.id)
                              }}
                              disabled={busy}
                              className="rounded bg-danger/10 px-2 py-1 text-[11px] font-semibold text-danger hover:bg-danger/20"
                              title="Do not advance"
                            >
                              Reject
                            </button>
                          )}
                          {(isAdvancing || isRejected) && (
                            <button
                              onClick={(e) => {
                                e.stopPropagation()
                                handleResetSingle(c.application.id)
                              }}
                              disabled={busy}
                              className="rounded border border-slate-200 px-1.5 py-1 text-[11px] text-slate-500 hover:bg-slate-100"
                              title="Reset status"
                            >
                              ↺
                            </button>
                          )}
                        </div>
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
                    <Avatar name={activeCandidate.application.full_name} size="md" />
                    <div>
                      <h2 className="font-display text-xl font-bold text-bruin-900">
                        {activeCandidate.application.full_name}
                      </h2>
                      <p className="text-xs text-slate-500">
                        {[
                          activeCandidate.application.major,
                          activeCandidate.application.standing &&
                            STANDING_LABELS[activeCandidate.application.standing],
                          `Class of ${activeCandidate.application.grad_year}`,
                          `${
                            activeCandidate.application.gpa_type
                              ? GPA_TYPE_LABELS[activeCandidate.application.gpa_type]
                              : 'GPA'
                          } ${activeCandidate.application.gpa.toFixed(2)}`,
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
                      {isFinalStage ? '✓ Accept into TBG' : `Advance to ${STAGE_LABELS[nextCohortStage ?? 'decision']}`}
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => handleRejectSingle(activeCandidate.application.id)}
                      disabled={busy}
                    >
                      ✕ Reject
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
                  
                  {currentStage === 'application' && activeCandidate.ranking ? (
                    <div className="mt-3 grid grid-cols-3 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
                      <div>
                        <div className="font-mono text-2xl font-bold text-bruin-900">
                          {(activeCandidate.ranking.score * 100).toFixed(1)}
                        </div>
                        <div className="text-[11px] font-semibold text-slate-500 uppercase">
                          BT Strength
                        </div>
                      </div>
                      <div>
                        <div className="font-mono text-2xl font-bold text-slate-800">
                          {activeCandidate.ranking.wins} - {activeCandidate.ranking.losses}
                        </div>
                        <div className="text-[11px] font-semibold text-slate-500 uppercase">
                          Win - Loss Record
                        </div>
                      </div>
                      <div>
                        <div className="font-mono text-2xl font-bold text-slate-800">
                          {activeCandidate.ranking.comparison_count}
                        </div>
                        <div className="text-[11px] font-semibold text-slate-500 uppercase">
                          Comparisons
                        </div>
                      </div>
                    </div>
                  ) : activeCandidate.meanScore !== null ? (
                    <div className="mt-3 grid grid-cols-3 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-2xl font-bold text-emerald-600">
                            {activeCandidate.meanScore.toFixed(2)}
                          </span>
                          <RatingStars value={activeCandidate.meanScore} />
                        </div>
                        <div className="text-[11px] font-semibold text-slate-500 uppercase">
                          Consensus Mean
                        </div>
                      </div>
                      <div>
                        <div className="font-mono text-xl font-semibold text-slate-800">
                          {activeCandidate.lowScore?.toFixed(1) ?? '—'} - {activeCandidate.highScore?.toFixed(1) ?? '—'}
                        </div>
                        <div className="text-[11px] font-semibold text-slate-500 uppercase">
                          Score Dispersion
                        </div>
                      </div>
                      <div>
                        <div className="font-mono text-xl font-semibold text-slate-800">
                          {activeCandidate.reviewsCount} completed
                        </div>
                        <div className="text-[11px] font-semibold text-slate-500 uppercase">
                          Reviews Submitted
                        </div>
                      </div>
                    </div>
                  ) : (
                    <p className="mt-2 text-xs text-slate-500 italic">
                      No numeric rubric reviews recorded yet for this stage.
                    </p>
                  )}

                  {/* Individual Reviewer Feedback Cards */}
                  {activeCandidate.reviews.length > 0 && (
                    <div className="mt-4 space-y-3">
                      {activeCandidate.reviews.map((rev) => (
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

                {/* 2. Written Application Answers */}
                <section className="border-t border-slate-200 pt-5">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Application Essay Responses
                  </h3>
                  {activeCandidate.responses.length > 0 ? (
                    <div className="mt-3 space-y-4">
                      {activeCandidate.responses.map((resp, i) => (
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

                {/* 3. Documents & Resumes */}
                <section className="border-t border-slate-200 pt-5">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Candidate Documents
                  </h3>
                  <div className="mt-3 flex flex-wrap gap-3">
                    {activeCandidate.resumeUrl ? (
                      <a
                        href={activeCandidate.resumeUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-bruin-700 shadow-2xs hover:bg-slate-50"
                      >
                        📄 View Original Resume
                      </a>
                    ) : null}
                    {activeCandidate.nameBlockedResumeUrl ? (
                      <a
                        href={activeCandidate.nameBlockedResumeUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 shadow-2xs hover:bg-slate-50"
                      >
                        🔒 View Name-Blocked Resume
                      </a>
                    ) : null}
                  </div>
                </section>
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
                className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm outline-none focus:border-bruin-500 font-mono"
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
      <div className={`mt-1 font-mono text-2xl font-bold tabular ${toneClasses[tone]}`}>
        {value}
      </div>
      {subtext && <div className="mt-0.5 text-[11px] text-slate-400">{subtext}</div>}
    </Card>
  )
}
