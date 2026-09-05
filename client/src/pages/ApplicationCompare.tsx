import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { listPairwiseQueue, submitPairwiseComparison } from '../api/pairwise'
import { listUsers } from '../api/applications'
import { useAuthedSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import { resolveDocumentUrl } from '../lib/documents'
import type {
  GradeCohort,
  PairwiseApplicationSummary,
  PairwiseComparisonQueueItem,
  User,
} from '../types'
import { GRADE_COHORT_LABELS, type Cycle } from '../types'
import { useAsync } from '../components/useAsync'
import { useTopBarActions } from '../components/topbar'
import { Button, Card, EmptyState, SectionHeading, Spinner, formatDate } from '../components/ui'
import { ArrowRightIcon, CheckIcon, ExternalLinkIcon } from '../components/icons'
import PdfViewer from '../components/PdfViewer'
import ConfettiCanvas from '../components/ConfettiCanvas'
import { analytics } from '../lib/analytics'

function getPairComparisonLabel(item: PairwiseComparisonQueueItem): string {
  const cohortA =
    item.application_a.cohort
  const cohortB =
    item.application_b.cohort

  if (cohortA === cohortB) {
    return `${GRADE_COHORT_LABELS[cohortA]} Pool`
  }
  return `${GRADE_COHORT_LABELS[cohortA]} vs ${GRADE_COHORT_LABELS[cohortB]}`
}

/**
 * Name-blind application comparison (Application / Resume Round).
 *
 * Evaluates candidate pairs side-by-side with names/emails masked.
 * Results feed the Bradley-Terry ranking algorithm in Postgres.
 */
export default function ApplicationCompare() {
  const { user, role } = useAuthedSession()
  const { cycle } = useCycle()
  const [showOnlyMine, setShowOnlyMine] = useState(true)
  const [queueOpen, setQueueOpen] = useState(false)
  const [celebrating, setCelebrating] = useState(false)

  function handleCelebrate() {
    setCelebrating(true)
    setTimeout(() => {
      setCelebrating(false)
    }, 1400)
  }

  const targetReviewerId = role === 'admin' && !showOnlyMine ? null : user.id

  const { data, loading, refetch } = useAsync<PairwiseComparisonQueueItem[]>(
    () =>
      cycle
        ? listPairwiseQueue(cycle.id, user.id, role, targetReviewerId)
        : Promise.resolve([]),
    [cycle?.id, user.id, role, targetReviewerId],
  )

  const [localQueue, setLocalQueue] = useState<PairwiseComparisonQueueItem[]>([])

  useEffect(() => {
    if (data) {
      setLocalQueue(data)
    }
  }, [data])

  const { data: users } = useAsync<User[]>(listUsers, [])
  const userById = useMemo(
    () => new Map((users ?? []).map((u) => [u.id, u])),
    [users],
  )

  const queue = localQueue
  const unfinished = queue.filter((item) => !item.comparison.submitted_at)
  const completed = queue.length - unfinished.length
  const allCompleted = queue.length > 0 && unfinished.length === 0

  const [selectedId, setSelectedId] = useState<string | null>(null)

  useEffect(() => {
    if (selectedId && queue.some((item) => item.comparison.id === selectedId)) return
    if (unfinished.length > 0) {
      setSelectedId(unfinished[0].comparison.id)
    } else if (queue.length > 0) {
      setSelectedId(queue[0].comparison.id)
    } else {
      setSelectedId(null)
    }
  }, [selectedId, queue, unfinished])

  const selected =
    queue.find((item) => item.comparison.id === selectedId) ??
    unfinished[0] ??
    queue[0] ??
    null

  const selectedIndex = selected
    ? queue.findIndex((item) => item.comparison.id === selected.comparison.id)
    : -1

  function goNext(fromId: string, queueSnapshot?: PairwiseComparisonQueueItem[]) {
    const q = queueSnapshot ?? queue
    const index = q.findIndex((item) => item.comparison.id === fromId)
    const after = q
      .slice(index + 1)
      .find((item) => !item.comparison.submitted_at)
    const anywhere = q.find(
      (item) => !item.comparison.submitted_at && item.comparison.id !== fromId,
    )
    setSelectedId((after ?? anywhere ?? q[index] ?? q[0])?.comparison.id ?? null)
  }

  function step(delta: number) {
    if (selectedIndex < 0) return
    const target = queue[selectedIndex + delta]
    if (target) setSelectedId(target.comparison.id)
  }

  async function handleSubmitChoice(submission: {
    comparisonId: string
    winnerApplicationId: string
    reasonTags: PairwiseComparisonReason[]
    notes: string
    pool: ApplicantPool
  }) {
    const prevQueue = localQueue
    const now = new Date().toISOString()

    // 1. Optimistically update localQueue
    const nextQueue = localQueue.map((item) => {
      if (item.comparison.id !== submission.comparisonId) return item
      return {
        ...item,
        comparison: {
          ...item.comparison,
          winner_application_id: submission.winnerApplicationId,
          reason_tags: submission.reasonTags,
          notes: submission.notes,
          submitted_at: item.comparison.submitted_at ?? now,
        },
      }
    })
    setLocalQueue(nextQueue)

    // 2. Immediate celebration & advance to next pair (0ms perceived latency)
    handleCelebrate()
    goNext(submission.comparisonId, nextQueue)

    // 3. Persist in background with rollback on error
    try {
      await submitPairwiseComparison({
        comparisonId: submission.comparisonId,
        winnerApplicationId: submission.winnerApplicationId,
        reasonTags: submission.reasonTags,
        notes: submission.notes,
      })
      analytics.submitComparison({ pool: submission.pool })
    } catch (err) {
      // Rollback optimistic state and return focus to failing comparison
      setLocalQueue(prevQueue)
      setSelectedId(submission.comparisonId)
      throw err
    }
  }

  // TopBar progress indicator (single clean progress counter badge)
  useTopBarActions(
    () => (
      <>
        {queue.length > 0 && (
          <span
            className="flex h-10 w-10 shrink-0 flex-col items-center justify-center rounded-full border-2 border-bruin-600 bg-white text-bruin-700 shadow-xs"
            title={`${completed} of ${queue.length} submitted`}
          >
            <span className="text-xs font-bold leading-none">{completed}</span>
            <span className="text-[7px] font-semibold uppercase tracking-wide text-slate-500">done</span>
          </span>
        )}
      </>
    ),
    [completed, queue.length],
  )

  if (loading) {
    return (
      <Card>
        <Spinner label="Loading comparison queue" />
      </Card>
    )
  }

  if (!cycle) {
    return (
      <Card className="p-6">
        <EmptyState title="No active recruitment cycle found." />
      </Card>
    )
  }

  if (!selected) {
    return (
      <Card className="p-6">
        <EmptyState
          title={
            role === 'admin' && showOnlyMine
              ? 'No comparisons assigned to you'
              : 'No application comparisons assigned'
          }
          hint={
            role === 'admin'
              ? showOnlyMine
                ? 'You currently have no pairs assigned directly to your reviewer account. You can switch to view all reviewer pairs or generate new assignments.'
                : 'Generate comparison pairs from the Pairwise Generator screen to start reviewing.'
              : 'Assigned comparisons will appear here when an admin assigns them to you.'
          }
        />
        {role === 'admin' && (
          <div className="mt-4 flex justify-center gap-3">
            {showOnlyMine && (
              <Button variant="secondary" onClick={() => setShowOnlyMine(false)}>
                View All Reviewer Pairs
              </Button>
            )}
            <Link to="/rankings?stage=application">
              <Button>Go to Pairwise Generator <ArrowRightIcon /></Button>
            </Link>
          </div>
        )}
      </Card>
    )
  }

  return (
    <div className="space-y-6">
      {cycle && cycle.current_phase !== 'grading' && (
        <div className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-5 py-3 text-sm font-medium text-amber-900 shadow-sm">
          <span>⚠️ Grading is currently locked for this round (Phase: {cycle.current_phase}).</span>
        </div>
      )}

      <SectionHeading
        title="Compare Applications"
        subtitle={`Pick the stronger candidate in each assigned pair (${cycle.name}).`}
        action={
          <div className="flex flex-wrap items-center justify-end gap-3 sm:gap-4">
            {role === 'admin' && (
              <div className="flex items-center rounded-xl border border-slate-200 bg-white p-1 text-xs font-medium text-slate-600 shadow-xs">
                <button
                  type="button"
                  onClick={() => setShowOnlyMine(true)}
                  className={`rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
                    showOnlyMine
                      ? 'bg-bruin-800 font-semibold text-white shadow-sm'
                      : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  My assigned queue
                </button>
                <button
                  type="button"
                  onClick={() => setShowOnlyMine(false)}
                  className={`rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
                    !showOnlyMine
                      ? 'bg-bruin-800 font-semibold text-white shadow-sm'
                      : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  All reviewer pairs
                </button>
              </div>
            )}

            {/* View Queue Button */}
            <button
              type="button"
              onClick={() => setQueueOpen(true)}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-sm hover:bg-slate-50 hover:text-slate-900 cursor-pointer transition"
            >
              <svg className="h-4 w-4 text-slate-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
              </svg>
              <span>View Queue</span>
              <span className="rounded-full bg-bruin-50 px-2 py-0.5 text-xs font-bold text-bruin-800 border border-bruin-200">
                {completed}/{queue.length}
              </span>
            </button>
          </div>
        }
      />

      {/* Completion Milestone Card when all assigned pairs are submitted */}
      {allCompleted && (
        <Card className="relative overflow-hidden border-2 border-gold-400/80 bg-gradient-to-br from-amber-50/70 via-white to-blue-50/50 p-6 shadow-sm">
          <div className="flex flex-col items-center text-center sm:flex-row sm:text-left sm:justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gold-400 text-2xl shadow-sm">
                🏆
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  All {queue.length} Comparisons Completed!
                </h3>
                <p className="text-xs text-slate-600">
                  You have reviewed and submitted every candidate pair in your assigned queue.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setQueueOpen(true)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Review Submitted Queue
              </button>
              {role === 'admin' && (
                <Link
                  to="/rankings?stage=application"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-bruin-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-bruin-700"
                >
                  Pairwise Generator
                  <ArrowRightIcon />
                </Link>
              )}
            </div>
          </div>
        </Card>
      )}

      <div className="relative">
        {celebrating && (
          <div className="absolute inset-0 z-40 overflow-hidden rounded-xl">
            <ConfettiCanvas
              durationMs={1500}
              particleCount={85}
              onComplete={() => {}}
            />
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-900/40 backdrop-blur-xs transition-all duration-300">
              <div className="flex scale-100 flex-col items-center gap-3 rounded-2xl border border-gold-300/40 bg-white/95 px-8 py-6 text-center shadow-2xl backdrop-blur-md">
                <div className="flex h-14 w-14 items-center justify-center rounded-full bg-gradient-to-tr from-gold-400 to-amber-300 text-bruin-900 shadow-md">
                  <CheckIcon className="h-7 w-7" />
                </div>
                <div>
                  <h3 className="font-display text-lg font-bold text-slate-900">
                    Choice Recorded!
                  </h3>
                  <p className="mt-0.5 text-xs font-medium text-slate-500">
                    Prepping next candidate pair…
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}
        <ComparisonPane
          key={selected.comparison.id}
          item={selected}
          role={role}
          currentIndex={selectedIndex}
          totalCount={queue.length}
          hasPrev={selectedIndex > 0}
          hasNext={selectedIndex < queue.length - 1}
          onPrev={() => step(-1)}
          onNextPair={() => step(1)}
          assignedReviewerName={
            userById.get(selected.comparison.reviewer_id)?.full_name ?? 'Unknown reviewer'
          }
          isMine={selected.comparison.reviewer_id === user.id}
          onCelebrate={handleCelebrate}
          isParentCelebrating={celebrating}
          cycle={cycle}
          onSubmitChoice={handleSubmitChoice}
        />
      </div>

      {/* Slide-over Queue Panel */}
      {queueOpen && (
        <ComparisonQueueDrawer
          queue={queue}
          selectedId={selected.comparison.id}
          userById={userById}
          role={role}
          showOnlyMine={showOnlyMine}
          setShowOnlyMine={setShowOnlyMine}
          onSelect={(id) => {
            setSelectedId(id)
            setQueueOpen(false)
          }}
          onClose={() => setQueueOpen(false)}
        />
      )}
    </div>
  )
}

function ComparisonPane({
  item,
  role,
  currentIndex,
  totalCount,
  hasPrev,
  hasNext,
  onPrev,
  onNextPair,
  assignedReviewerName,
  onSubmitChoice,
  onCelebrate,
  isParentCelebrating,
  isMine,
  cycle,
}: {
  item: PairwiseComparisonQueueItem
  role: 'admin' | 'member' | 'applicant'
  currentIndex: number
  totalCount: number
  hasPrev: boolean
  hasNext: boolean
  onPrev: () => void
  onNextPair: () => void
  assignedReviewerName: string
  onSubmitChoice: (submission: {
    comparisonId: string
    winnerApplicationId: string
    reasonTags: PairwiseComparisonReason[]
    notes: string
    pool: ApplicantPool
  }) => Promise<void>
  onCelebrate: () => void
  isParentCelebrating: boolean
  isMine: boolean
  cycle?: Cycle | null
}) {
  const [winnerId, setWinnerId] = useState<string | null>(
    item.comparison.winner_application_id,
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Reset winner state if active comparison item changes
  useEffect(() => {
    setWinnerId(item.comparison.winner_application_id)
    setError(null)
  }, [item.comparison.id, item.comparison.winner_application_id])

  const submitted = item.comparison.submitted_at !== null
  const canSubmit = winnerId !== null && !saving && !isParentCelebrating && isMine && cycle?.current_phase === 'grading'
  const poolLabel = getPairComparisonLabel(item)

  async function save() {
    if (!winnerId) return
    setSaving(true)
    setError(null)
    try {
      await onSubmitChoice({
        comparisonId: item.comparison.id,
        winnerApplicationId: winnerId,
        reasonTags: item.comparison.reason_tags ?? [],
        notes: item.comparison.notes ?? '',
        pool: item.comparison.pool,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit this comparison.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card className="relative shadow-sm">
      {/* Top Banner with Navigation & Grade Cohort Context */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50/70 px-5 py-3.5">
        <div className="flex items-center gap-3">
          {/* Previous / Next Stepper */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onPrev}
              disabled={!hasPrev || isParentCelebrating}
              aria-label="Previous pair"
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-100 disabled:opacity-30"
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
              </svg>
            </button>
            <button
              type="button"
              onClick={onNextPair}
              disabled={!hasNext || isParentCelebrating}
              aria-label="Next pair"
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-100 disabled:opacity-30"
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
              </svg>
            </button>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-slate-700">
              Pair {currentIndex + 1} <span className="font-normal text-slate-400">/ {totalCount}</span>
            </span>
            <span className="inline-flex items-center rounded bg-bruin-100 px-2 py-0.5 text-xs font-semibold text-bruin-800">
              {poolLabel}
            </span>
            {role === 'admin' && (
              <span className="text-xs text-slate-500">
                · Assigned to <strong>{assignedReviewerName}</strong>
              </span>
            )}
          </div>
        </div>

        {submitted ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-700">
            <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
            </svg>
            Submitted {formatDate(item.comparison.submitted_at!)}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800">
            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
            Awaiting Comparison
          </span>
        )}
      </div>

      {/* Side-by-side Candidate Cards */}
      <div className="grid gap-0 lg:grid-cols-2 lg:divide-x lg:divide-slate-200">
        <CandidateCard
          candidate={item.application_a}
          label="Candidate 1"
          selected={winnerId === item.application_a.id}
          onSelect={() => setWinnerId(item.application_a.id)}
          isMine={isMine}
          disabled={cycle?.current_phase !== 'grading'}
        />
        <CandidateCard
          candidate={item.application_b}
          label="Candidate 2"
          selected={winnerId === item.application_b.id}
          onSelect={() => setWinnerId(item.application_b.id)}
          isMine={isMine}
          disabled={cycle?.current_phase !== 'grading'}
        />
      </div>

      {/* Submission Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 bg-slate-50/50 px-6 py-4">
        <div>
          {winnerId ? (
            <p className="text-sm font-medium text-slate-700">
              Selected winner:{' '}
              <span className="font-semibold text-bruin-700">
                {winnerId === item.application_a.id ? 'Candidate 1' : 'Candidate 2'}
              </span>
            </p>
          ) : (
            <p className="text-sm text-slate-500">
              Click &quot;Choose as stronger&quot; on Candidate 1 or Candidate 2 above to record your vote.
            </p>
          )}
          {error && <p className="mt-1 text-sm font-medium text-red-600">{error}</p>}
        </div>

        <div className="flex items-center gap-3"> 
          <Button onClick={save} disabled={!canSubmit} className="min-w-36">
            {!isMine ? (
              'Not Assigned'
            ) : cycle?.current_phase !== 'grading' ? (
              'Grading Locked'
            ) : saving ? (
              'Submitting…'
            ) : isParentCelebrating ? (
              <>
                <CheckIcon /> Recorded!
              </>
            ) : submitted ? (
              'Update Choice'
            ) : (
              <>
                Submit &amp; Next Pair <ArrowRightIcon />
              </>
            )}
          </Button>
        </div>
      </div>
    </Card>
  )
}

function CandidateCard({
  candidate,
  label = 'Candidate 1',
  selected,
  onSelect,
  isMine,
  disabled,
}: {
  candidate: PairwiseApplicationSummary
  label?: string
  selected: boolean
  onSelect: () => void
  isMine: boolean
  disabled?: boolean
}) {
  const previewUrl = resolveDocumentUrl(candidate.name_blocked_resume_url)
  const isGoogleDrive = previewUrl?.includes('drive.google.com')
  const cohort = candidate.cohort as GradeCohort
  const cohortLabel = GRADE_COHORT_LABELS[cohort]

  return (
    <section className={`flex flex-col h-full transition-colors ${selected ? 'bg-bruin-50/40' : ''}`}>
      <div className="flex flex-col space-y-4 p-6 flex-1">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-display text-xl font-bold text-slate-900">
                {label}
              </h2>
              {selected && (
                <span className="inline-flex items-center rounded-full bg-bruin-600 px-2 py-0.5 text-[10px] font-bold text-white uppercase tracking-wider">
                  Selected
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              <span className="font-semibold text-slate-700">{cohortLabel}</span> ·{' '}
              {candidate.major} · GPA {candidate.gpa.toFixed(2)}
            </p>
          </div>
        </div>

        {/* Name-blind resume via PdfViewer */}
        <div>
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Candidate resume ({cohortLabel})
            </span>
            {previewUrl && (
              <a
                href={previewUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-bruin-600 hover:underline"
              >
                {isGoogleDrive ? 'Open in Google Drive' : 'Open in new tab'}
                <ExternalLinkIcon />
              </a>
            )}
          </div>

          <PdfViewer
            key={candidate.id}
            url={candidate.name_blocked_resume_url}
            title={`${label} Redacted Resume`}
            className="w-full shadow-inner"
          />

          {candidate.responses && candidate.responses.length > 0 && (
            <div className="mt-6 flex flex-col gap-4 border-t border-slate-200 pt-5">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Free Responses
              </h3>
              {candidate.responses.map((resp, i) => (
                <div key={resp.prompt_id || i} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <p className="mb-2 text-xs font-semibold text-slate-900">{resp.prompt}</p>
                  <p className="whitespace-pre-wrap text-sm text-slate-700">{resp.answer}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      
      {/* Sticky footer for the button */}
      <div className={`sticky bottom-0 mt-auto border-t border-slate-200 p-4 backdrop-blur-sm z-10 flex justify-center shadow-[0_-4px_6px_-1px_rgba(0,0,0,0.05)] ${selected ? 'bg-bruin-100/95' : 'bg-bruin-50/95'}`}>
        <Button
          variant={selected ? 'primary' : 'secondary'}
          onClick={onSelect}
          disabled={!isMine || disabled}
          className={`w-full max-w-xs ${
            selected 
              ? 'bg-bruin-600 text-white hover:bg-bruin-700' 
              : '!bg-transparent !border-slate-200 !shadow-none text-slate-500 hover:text-slate-700 hover:!bg-white/60 hover:!border-slate-300'
          }`}
        >
          {selected ? (
            <>
              <CheckIcon /> Stronger Candidate
            </>
          ) : (
            'Choose as stronger'
          )}
        </Button>
      </div>
    </section>
  )
}

function ComparisonQueueDrawer({
  queue,
  selectedId,
  userById,
  role,
  showOnlyMine,
  setShowOnlyMine,
  onSelect,
  onClose,
}: {
  queue: PairwiseComparisonQueueItem[]
  selectedId: string
  userById: Map<string, User>
  role: 'admin' | 'member' | 'applicant'
  showOnlyMine: boolean
  setShowOnlyMine: (val: boolean) => void
  onSelect: (id: string) => void
  onClose: () => void
}) {
  const [selectedCohort, setSelectedCohort] = useState<GradeCohort | 'all'>('all')
  const [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'submitted'>('all')
  const [searchQuery, setSearchQuery] = useState('')

  // Close on Escape key
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  const completed = queue.filter((item) => item.comparison.submitted_at !== null).length
  const percent = queue.length > 0 ? Math.round((completed / queue.length) * 100) : 0

  const filteredQueue = useMemo(() => {
    return queue.filter((item) => {
      const cohortA = item.application_a.cohort
      const cohortB = item.application_b.cohort

      if (selectedCohort !== 'all' && cohortA !== selectedCohort && cohortB !== selectedCohort) {
        return false
      }
      const done = item.comparison.submitted_at !== null
      if (statusFilter === 'open' && done) return false
      if (statusFilter === 'submitted' && !done) return false
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase()
        const codeA = item.application_a.display_code.toLowerCase()
        const codeB = item.application_b.display_code.toLowerCase()
        const reviewer = (userById.get(item.comparison.reviewer_id)?.full_name ?? '').toLowerCase()
        if (!codeA.includes(q) && !codeB.includes(q) && !reviewer.includes(q)) return false
      }
      return true
    })
  }, [queue, selectedCohort, statusFilter, searchQuery, userById])

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Backdrop */}
      <button
        type="button"
        className="absolute inset-0 bg-slate-900/40 backdrop-blur-xs transition-opacity"
        onClick={onClose}
        aria-label="Close comparison queue drawer"
      />

      {/* Slide-over Container */}
      <div className="relative flex h-full w-full max-w-md flex-col bg-white shadow-2xl">
        {/* Header */}
        <div className="border-b border-slate-200 px-6 py-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-900">Comparison Queue</h2>
              <p className="text-xs text-slate-500">
                {completed} of {queue.length} submitted ({percent}%)
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              aria-label="Close"
            >
              <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>

          {/* Progress Bar */}
          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full bg-bruin-600 transition-all duration-300"
              style={{ width: `${percent}%` }}
            />
          </div>

          {/* Admin Queue View Toggle */}
          {role === 'admin' && (
            <div className="mt-3 flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs font-medium">
              <button
                type="button"
                onClick={() => setShowOnlyMine(true)}
                className={`flex-1 rounded-md py-1 text-center transition-all ${
                  showOnlyMine
                    ? 'bg-white font-semibold text-slate-900 shadow-xs'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                My Queue
              </button>
              <button
                type="button"
                onClick={() => setShowOnlyMine(false)}
                className={`flex-1 rounded-md py-1 text-center transition-all ${
                  !showOnlyMine
                    ? 'bg-white font-semibold text-slate-900 shadow-xs'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                All Reviewers
              </button>
            </div>
          )}

          {/* Search & Filters */}
          <div className="mt-3 space-y-2">
            <input
              type="text"
              placeholder="Search candidate code or reviewer…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-800 placeholder-slate-400 focus:border-bruin-500 focus:outline-none focus:ring-1 focus:ring-bruin-500"
            />

            {/* Filter Dropdowns */}
            <div className="grid grid-cols-2 gap-2 pt-1">
              <div>
                <label className="block text-[10px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
                  Grade Cohort
                </label>
                <select
                  value={selectedCohort}
                  onChange={(e) => setSelectedCohort(e.target.value as GradeCohort | 'all')}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 shadow-xs focus:border-bruin-500 focus:outline-none focus:ring-1 focus:ring-bruin-500"
                >
                  <option value="all">All Grades</option>
                  <option value="freshman">Freshman</option>
                  <option value="sophomore">Sophomore</option>
                  <option value="junior">Junior</option>
                  <option value="junior_transfer">Junior Transfer</option>
                  <option value="senior">Senior</option>
                </select>
              </div>

              <div>
                <label className="block text-[10px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
                  Review Status
                </label>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as 'all' | 'open' | 'submitted')}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 shadow-xs focus:border-bruin-500 focus:outline-none focus:ring-1 focus:ring-bruin-500"
                >
                  <option value="all">All Statuses</option>
                  <option value="open">Open (Awaiting)</option>
                  <option value="submitted">Submitted</option>
                </select>
              </div>
            </div>
          </div>
        </div>

        {/* Pairwise Queue List */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
          {filteredQueue.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">
              No comparison pairs matching your filter criteria.
            </div>
          ) : (
            filteredQueue.map((item) => {
              const active = item.comparison.id === selectedId
              const done = item.comparison.submitted_at !== null
              const index = queue.findIndex((q) => q.comparison.id === item.comparison.id)
              const pairLabel = getPairComparisonLabel(item)

              return (
                <button
                  key={item.comparison.id}
                  type="button"
                  onClick={() => onSelect(item.comparison.id)}
                  className={`flex w-full items-center justify-between gap-3 px-6 py-3.5 text-left transition-colors ${
                    active ? 'bg-bruin-50 ring-1 ring-inset ring-bruin-300/70' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-xs text-slate-900">Pair {index + 1}</span>
                      <span className="text-xs text-slate-500 font-normal">
                        · Candidate 1 vs Candidate 2
                      </span>
                      {active && (
                        <span className="rounded bg-bruin-600 px-1.5 py-0.2 text-[9px] font-bold text-white uppercase">
                          Current
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-500">
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-700">
                        {pairLabel}
                      </span>
                      {role === 'admin' && (
                        <span className="truncate">
                          · {userById.get(item.comparison.reviewer_id)?.full_name ?? 'Unknown reviewer'}
                        </span>
                      )}
                    </div>
                  </div>

                  <span
                    className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      done ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'
                    }`}
                  >
                    {done ? 'Submitted' : 'Open'}
                  </span>
                </button>
              )
            })
          )}
        </div>

        {/* Footer */}
        <div className="border-t border-slate-200 bg-slate-50 px-6 py-3 text-right">
        </div>
      </div>
    </div>
  )
}
