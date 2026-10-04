import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { listPairwiseQueue, submitPairwiseComparison } from '../api/pairwise'
import { listUsers } from '../api/applications'
import { useAuthedSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import { resolveDocumentUrl } from '../lib/documents'
import type {
  ApplicantPool,
  GradeCohort,
  PairwiseApplicationSummary,
  PairwiseComparisonQueueItem,
  PairwiseComparisonReason,
  User,
} from '../types'
import { GRADE_COHORT_LABELS, type Cycle } from '../types'
import { useAsync } from '../components/useAsync'
import { Button, Card, Drawer, EmptyState, SectionHeading, Spinner, formatDate } from '../components/ui'
import { ArrowRightIcon, CheckIcon, ExternalLinkIcon } from '../components/icons'
import PdfViewer from '../components/PdfViewer'
import { MOBILE_QUERY, useMediaQuery } from '../lib/useMediaQuery'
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
  const [guidelinesOpen, setGuidelinesOpen] = useState(false)
  const [celebrating, setCelebrating] = useState(false)

  function handleCelebrate() {
    setCelebrating(true)
    setTimeout(() => {
      setCelebrating(false)
    }, 1400)
  }

  const targetReviewerId = role === 'admin' && !showOnlyMine ? null : user.id

  const { data, loading } = useAsync<PairwiseComparisonQueueItem[]>(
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
                View all reviewer pairs
              </Button>
            )}
            <Link to="/rankings">
              <Button>Go to pairwise generator <ArrowRightIcon /></Button>
            </Link>
          </div>
        )}
      </Card>
    )
  }

  return (
    <div className="space-y-6">
      {cycle && cycle.current_phase !== 'grading' && (
        <div className="flex items-center gap-2 rounded-xl border border-warning/30 bg-warning-bg px-5 py-3 text-sm font-medium text-warning-fg shadow-sm">
          <span>Grading is locked for this round (phase: {cycle.current_phase}).</span>
        </div>
      )}

      <SectionHeading
        title="Compare Applications"
        subtitle={cycle.name}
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

            {/* What this round is judged on. A drawer rather than inline text:
                the two resume panes below already own the screen, and guidance
                is read once or twice and then recalled. */}
            <button
              type="button"
              onClick={() => setGuidelinesOpen(true)}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-sm hover:bg-slate-50 hover:text-slate-900 cursor-pointer transition"
            >
              <svg className="h-4 w-4 text-slate-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253"
                />
              </svg>
              <span>Guidelines</span>
            </button>

            {/* View Queue Button — its badge is the round's progress count (the
                top bar's "done" circle used to repeat it). */}
            <button
              type="button"
              onClick={() => setQueueOpen(true)}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-sm hover:bg-slate-50 hover:text-slate-900 cursor-pointer transition"
            >
              <svg className="h-4 w-4 text-slate-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
              </svg>
              <span>View queue</span>
              <span className="rounded-full bg-bruin-50 px-2 py-0.5 text-xs font-bold text-bruin-800 border border-bruin-200">
                {completed}/{queue.length}
              </span>
            </button>
          </div>
        }
      />

      {allCompleted && (
        <Card className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <p className="text-sm font-semibold text-slate-900">
            All {queue.length} comparisons submitted
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setQueueOpen(true)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Review queue
            </button>
            {role === 'admin' && (
              <Link
                to="/rankings"
                className="inline-flex items-center gap-1.5 rounded-lg bg-bruin-800 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-bruin-900"
              >
                Pairwise generator
                <ArrowRightIcon />
              </Link>
            )}
          </div>
        </Card>
      )}

      <div className="relative">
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

      {guidelinesOpen && <ReviewGuidelinesDrawer onClose={() => setGuidelinesOpen(false)} />}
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
  isParentCelebrating: boolean
  isMine: boolean
  cycle?: Cycle | null
}) {
  const [winnerId, setWinnerId] = useState<string | null>(
    item.comparison.winner_application_id,
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<'a' | 'b'>('a')

  /**
   * Below `md` the two candidates are tabs, not columns — and a tab the reviewer
   * has not opened is not rendered at all. Each CandidateCard mounts a PdfViewer,
   * which pulls in pdf.js, fetches the resume and rasterizes a page; hiding the
   * inactive one with `display: none` paid that twice on every pair, on the
   * device least able to afford it.
   *
   * Once a tab HAS been opened it stays mounted and is hidden with CSS, because
   * the whole job here is flipping between the two: unmounting would re-fetch and
   * re-render the PDF, and lose the reviewer's page and zoom, on every flip.
   * `mounted` is scoped to a comparison id so the next pair starts clean rather
   * than inheriting the last one's second pane.
   */
  const isMobile = useMediaQuery(MOBILE_QUERY)
  const [mounted, setMounted] = useState<{ id: string; tabs: ('a' | 'b')[] }>(() => ({
    id: item.comparison.id,
    tabs: [activeTab],
  }))
  const mountedTabs = mounted.id === item.comparison.id ? mounted.tabs : [activeTab]
  const paneRendered = (tab: 'a' | 'b') => !isMobile || mountedTabs.includes(tab)

  function selectTab(tab: 'a' | 'b') {
    setActiveTab(tab)
    setMounted((prev) =>
      prev.id === item.comparison.id
        ? prev.tabs.includes(tab)
          ? prev
          : { id: prev.id, tabs: [...prev.tabs, tab] }
        : { id: item.comparison.id, tabs: [tab] },
    )
  }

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
      {/* Top Banner with Navigation & Grade cohort Context */}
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
          <span className="inline-flex items-center gap-1 rounded-full bg-success-bg px-3 py-1 text-xs font-semibold text-success-fg">
            <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
            </svg>
            Submitted {formatDate(item.comparison.submitted_at!)}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 rounded-full bg-warning-bg px-2.5 py-1 text-xs font-semibold text-warning-fg">
            <span className="h-1.5 w-1.5 rounded-full bg-warning" />
            Awaiting comparison
          </span>
        )}
      </div>

      {/* Mobile Tab Bar. Sticky offsets are measured inside <main>'s padding,
          and on phones that top padding is the strip the floating menu button
          sits in (AppLayout) — so the negative top pins the bar flush to the
          screen's top edge instead of 4rem down with the page showing above it.
          The menu button slides away as you scroll down, leaving it clear. */}
      {isMobile && (
        <div
          role="tablist"
          aria-label="Candidate"
          className="flex sticky -top-[calc(4rem+env(safe-area-inset-top))] z-20 bg-white border-b border-slate-200 shadow-sm"
        >
          <button
            role="tab"
            aria-selected={activeTab === 'a'}
            aria-controls="candidate-pane-a"
            className={`flex-1 py-3 text-sm font-bold text-center border-b-2 ${activeTab === 'a' ? 'border-bruin-600 text-bruin-800' : 'border-transparent text-slate-500'}`}
            onClick={() => selectTab('a')}
          >
            Candidate 1
          </button>
          <button
            role="tab"
            aria-selected={activeTab === 'b'}
            aria-controls="candidate-pane-b"
            className={`flex-1 py-3 text-sm font-bold text-center border-b-2 ${activeTab === 'b' ? 'border-bruin-600 text-bruin-800' : 'border-transparent text-slate-500'}`}
            onClick={() => selectTab('b')}
          >
            Candidate 2
          </button>
        </div>
      )}

      {/* Side-by-side Candidate Cards */}
      <div className="grid gap-0 md:grid-cols-2 md:divide-x md:divide-slate-200">
        {paneRendered('a') && (
          <div
            id="candidate-pane-a"
            hidden={isMobile && activeTab !== 'a'}
          >
            <CandidateCard
              candidate={item.application_a}
              label="Candidate 1"
              selected={winnerId === item.application_a.id}
              onSelect={() => setWinnerId(item.application_a.id)}
              isMine={isMine}
              disabled={cycle?.current_phase !== 'grading'}
            />
          </div>
        )}
        {paneRendered('b') && (
          <div
            id="candidate-pane-b"
            hidden={isMobile && activeTab !== 'b'}
          >
            <CandidateCard
              candidate={item.application_b}
              label="Candidate 2"
              selected={winnerId === item.application_b.id}
              onSelect={() => setWinnerId(item.application_b.id)}
              isMine={isMine}
              disabled={cycle?.current_phase !== 'grading'}
            />
          </div>
        )}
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
          {error && <p className="mt-1 text-sm font-medium text-danger">{error}</p>}
        </div>

        <div className="flex items-center gap-3"> 
          <Button onClick={save} disabled={!canSubmit} className="min-w-36">
            {!isMine ? (
              'Not assigned'
            ) : cycle?.current_phase !== 'grading' ? (
              'Grading locked'
            ) : saving ? (
              'Submitting…'
            ) : isParentCelebrating ? (
              <>
                <CheckIcon /> Recorded
              </>
            ) : submitted ? (
              'Update choice'
            ) : (
              <>
                Submit &amp; next pair <ArrowRightIcon />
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
              {candidate.major} ·{' '}
              {candidate.gpa === null ? 'GPA not reported' : `GPA ${candidate.gpa.toFixed(2)}`}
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
                Open in new tab
                <ExternalLinkIcon />
              </a>
            )}
          </div>

          <PdfViewer
            key={candidate.id}
            url={candidate.name_blocked_resume_url}
            title={`${label} Redacted Resume`}
            className="w-full shadow-inner"
            syncStatus={candidate.name_blocked_resume_sync_status}
          />

          {candidate.responses && candidate.responses.length > 0 && (
            <div className="mt-6 flex flex-col gap-4 border-t border-slate-200 pt-5">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Free responses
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
      {/* Sticky rather than fixed on mobile too. `fixed` took this out of the
          document, so it floated over whatever happened to be beneath it and
          needed a matching `pb-24` on the grid to reserve room — a spacer that
          had to be kept in sync by hand. Sticky keeps it pinned to the bottom of
          the pane while it still occupies its own space in the flow. */}
      <div className={`sticky bottom-0 z-10 mt-auto flex justify-center border-t border-slate-200 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] backdrop-blur-sm shadow-[0_-4px_6px_-1px_rgba(0,0,0,0.05)] md:pb-4 ${selected ? 'bg-bruin-100/95' : 'bg-bruin-50/95'}`}>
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
              <CheckIcon /> Stronger candidate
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

  /**
   * Open the drawer on the pair being reviewed. A full queue here runs to a few
   * hundred rows, so opening pinned to the top meant scrolling most of the list
   * to find the one you are standing on. Mount only — picking a row closes it.
   */
  const selectedRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: 'center' })
  }, [])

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
    <Drawer label="Comparison queue" onClose={onClose} className="max-w-md">
        {/* Header */}
        <div className="border-b border-slate-200 px-6 py-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-900">Queue</h2>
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
                My queue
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
                All reviewers
              </button>
            </div>
          )}

          {/* Search & Filters */}
          <div className="mt-3 space-y-2">
            <input
              type="text"
              placeholder="Filter pairs or reviewer…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-800 placeholder-slate-400 focus:border-bruin-500 focus:outline-none focus:ring-1 focus:ring-bruin-500"
            />

            {/* Filter Dropdowns */}
            <div className="grid grid-cols-2 gap-2 pt-1">
              <div>
                <label className="block text-[10px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
                  Grade cohort
                </label>
                <select
                  value={selectedCohort}
                  onChange={(e) => setSelectedCohort(e.target.value as GradeCohort | 'all')}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 shadow-xs focus:border-bruin-500 focus:outline-none focus:ring-1 focus:ring-bruin-500"
                >
                  <option value="all">All grades</option>
                  <option value="freshman">Freshman</option>
                  <option value="sophomore">Sophomore</option>
                  <option value="junior">Junior</option>
                  <option value="junior_transfer">Junior Transfer</option>
                  <option value="senior">Senior</option>
                </select>
              </div>

              <div>
                <label className="block text-[10px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
                  Review status
                </label>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as 'all' | 'open' | 'submitted')}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 shadow-xs focus:border-bruin-500 focus:outline-none focus:ring-1 focus:ring-bruin-500"
                >
                  <option value="all">All statuses</option>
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
                  ref={active ? selectedRef : undefined}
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
                      done ? 'bg-success-bg text-success-fg' : 'bg-warning-bg text-warning-fg'
                    }`}
                  >
                    {done ? 'Submitted' : 'Open'}
                  </span>
                </button>
              )
            })
          )}
        </div>

    </Drawer>
  )
}

// ---------------------------------------------------------------------------
// Review guidelines
// ---------------------------------------------------------------------------

/**
 * The Application Rubric (Application_RubricF26), as reviewer-facing sections.
 *
 * Transcribed from the officers' own rubric, keeping its vocabulary —
 * "priorities" and "red flags" — rather than paraphrasing into a 1-5 scale.
 * `rubric_bands` answers "what does a 4 mean", which is the right question on
 * the grading screen and the wrong one here: nobody assigns a number on this
 * screen, they pick the stronger of two applications. Reusing RubricReference
 * would have looked consistent and read wrong.
 *
 * Scoped to the Application / Resume round, the one round this screen serves.
 * Kept as a constant rather than seeded into `rubric_bands` because round
 * config has no admin editor — every /api/scoring route is a GET — so the
 * wording changes by deploy either way, and this keeps it in one obvious file.
 *
 * `HOW_THIS_SCREEN_WORKS` below is NOT from the rubric: it is what the screen
 * itself does. Kept separate so rubric content and system behaviour are not
 * confused for one another when either is edited.
 */
const REVIEW_GUIDELINES: {
  heading: string
  body?: string
  note?: { label: string; points: string[] }
  priorities?: string[]
  redFlags?: string[]
}[] = [
  {
    heading: 'Resume format',
    priorities: [
      'Followed our resume format, or a reasonable professional format.',
      'Quantified bullet points.',
      'Solid resume formatting.',
    ],
    redFlags: [
      'Numerous spelling, grammar and format errors.',
      "Doesn't follow basic format.",
      'Very broad resume points that probably mean they actually did nothing.',
      'Uneasy on the eyes.',
    ],
    note: {
      label: 'GPA',
      points: ['4.0+ high school unweighted', '3.7+ business', '3.5+ STEM'],
    },
  },
  {
    heading: 'Experience',
    priorities: ['A solid professional experience, or several okay experiences.'],
    note: {
      label: 'Freshmen',
      points: [
        'Made the most out of their time in high school.',
        "Doesn't necessarily have to be an internship, but they did what they were passionate about and seem intelligent enough to contribute to the club positively.",
      ],
    },
  },
  {
    heading: 'Clubs and extracurriculars',
    priorities: [
      'High leadership experience.',
      'Demonstrated initiative.',
      'Multiple clubs or sports.',
    ],
  },
  {
    heading: 'Application questions',
    priorities: [
      'Show that they actually spent their time getting to know TBG — attending events, name dropping, personalising it.',
      'Mentions working with startups.',
      'Interest in consulting.',
      'Good personality.',
      'Well written, meets the length requirement.',
      'Used a question as an opportunity to showcase their personality, or something they are passionate about.',
    ],
    redFlags: [
      'Using the wrong club name.',
      'Sounding very cookie-cutter.',
      'Poorly written, or evidently AI.',
      'Did not meet the minimum response length.',
    ],
  },
  {
    heading: 'Sophomores',
    priorities: [
      'Consulting. We are a consulting club at the end of the day.',
      'Has established themselves at UCLA, with minimal things from high school.',
      'Had some sort of experience over the summer.',
    ],
    redFlags: [
      'No business involvement.',
      'In a finance club.',
      'Very evidently going into CS.',
      'Does not have an internship or substantial experience during their time at college.',
    ],
  },
]

/**
 * How the screen behaves — not rubric content.
 *
 * The rubric opens "compare two applicants from the same grade, pick the best
 * one", which this screen already enforces by pairing within a cohort. The rest
 * is detail a reviewer cannot get from the rubric because it is a property of
 * the tool: the resume shown is the redacted copy, and a GPA the applicant
 * never gave renders as "not reported" rather than as a low number.
 */
const HOW_THIS_SCREEN_WORKS = [
  'Compare the two applicants in front of you and pick the better one. Pairs are drawn from the same grade, and the ranking is computed across every reviewer\u2019s comparisons \u2014 so judge this pair on its own rather than trying to stay consistent with pairs you saw earlier.',
  'The round is name-blind. Names, emails and phone numbers are masked and the resume you see is the redacted copy. If you realise you know an applicant, tell an admin so the pair can be reassigned rather than adjusting for it yourself.',
  'A GPA shown as "not reported" means the applicant was not asked or left it blank. It is not a low GPA.',
]

/** The guidelines panel. Same slide-over the comparison queue uses. */
function ReviewGuidelinesDrawer({ onClose }: { onClose: () => void }) {
  return (
    <Drawer label="Application review rubric" onClose={onClose} className="max-w-lg">
      <div className="shrink-0 border-b border-slate-200 px-6 py-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-900">Application rubric</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Compare two applicants from the same grade. Pick the best one.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-500 hover:bg-slate-50 hover:text-slate-900"
          >
            Close
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
        {REVIEW_GUIDELINES.map((section) => (
          <section key={section.heading} className="px-6 py-4">
            <h3 className="text-sm font-semibold text-slate-900">{section.heading}</h3>
            {section.body && (
              <p className="mt-1.5 text-xs leading-relaxed text-slate-600">{section.body}</p>
            )}

            {section.priorities && (
              <>
                <p className="mt-3 text-xs font-semibold uppercase tracking-wide text-emerald-700">
                  Priorities
                </p>
                <ul className="mt-1.5 space-y-1.5">
                  {section.priorities.map((point) => (
                    <li key={point} className="flex gap-2 text-xs leading-relaxed text-slate-700">
                      <span aria-hidden className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-emerald-500" />
                      <span>{point}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}

            {section.redFlags && (
              <>
                <p className="mt-3 text-xs font-semibold uppercase tracking-wide text-rose-700">
                  Red flags
                </p>
                <ul className="mt-1.5 space-y-1.5">
                  {section.redFlags.map((point) => (
                    <li key={point} className="flex gap-2 text-xs leading-relaxed text-slate-700">
                      <span aria-hidden className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-rose-500" />
                      <span>{point}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}

            {section.note && (
              <div className="mt-3 rounded-lg bg-slate-50 px-3 py-2.5">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  {section.note.label}
                </p>
                <ul className="mt-1 space-y-1">
                  {section.note.points.map((point) => (
                    <li key={point} className="text-xs leading-relaxed text-slate-600">
                      {point}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        ))}

        <section className="bg-slate-50/60 px-6 py-4">
          <h3 className="text-sm font-semibold text-slate-900">How this screen works</h3>
          <ul className="mt-2 space-y-2">
            {HOW_THIS_SCREEN_WORKS.map((point) => (
              <li key={point} className="text-xs leading-relaxed text-slate-600">
                {point}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </Drawer>
  )
}
