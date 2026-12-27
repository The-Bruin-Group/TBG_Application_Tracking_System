import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { pairwiseQueueQuery, usersQuery } from '../lib/queries'
import { submitPairwiseComparison } from '../api/pairwise'
import { useAuthedSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import { resolveDocumentUrl } from '../lib/documents'
import { failedLoads } from '../lib/failedLoads'
import { COHORT_ORDER } from '../lib/rosterFilters'
import type {
  ApplicantPool,
  GradeCohort,
  PairwiseApplicationSummary,
  PairwiseComparisonQueueItem,
  PairwiseComparisonReason,
  User,
} from '../types'
import { GRADE_COHORT_LABELS, type Cycle } from '../types'
import { Button, Card, Drawer, EmptyState, LoadError, SectionHeading, Spinner, formatDate } from '../components/ui'
import { GroupHeading, GuidanceDrawer, GuidanceList } from '../components/GuidancePanel'
import { ArrowRightIcon, CheckIcon, ExternalLinkIcon } from '../components/icons'
import PdfViewer from '../components/PdfViewer'
import { EarnedEasterEgg } from '../components/EasterEgg'
import { EGG_THRESHOLD, eggSeenKey } from '../lib/easterEgg'
import lilhariImg from '../assets/lil-hari.jpg'
import { MOBILE_QUERY, useMediaQuery } from '../lib/useMediaQuery'
import { analytics } from '../lib/analytics'

/**
 * A submitted choice, applied over the server's copy of a pair until the server
 * answers for itself.
 *
 * `against` is the `dataUpdatedAt` the patch was made on top of. Any later
 * response supersedes it — that single comparison is how the patch retires,
 * rather than by matching fields, which would have to get the notes and the
 * reason tags right too and would strand a patch whenever it didn't.
 */
type SubmittedPatch = Pick<
  PairwiseComparisonQueueItem['comparison'],
  'winner_application_id' | 'reason_tags' | 'notes' | 'submitted_at'
> & { against: number }

/** A choice that didn't save, kept so the reviewer can send it again. */
interface FailedChoice {
  winnerId: string
  message: string
}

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

  /**
   * The queue, cached.
   *
   * This was useAsync, which fetches on mount and keeps nothing, so every visit
   * to this screen — and every flip of `showOnlyMine`, which is part of the
   * dependency list — re-fetched the whole queue. That payload is not small:
   * data/grading.ts puts each candidate's full essay text on every item, and it
   * re-signs every pair's resume in one batch, minting URLs the browser then
   * treated as new objects and downloaded again.
   *
   * React Query's defaults (main.tsx: staleTime 30s, no refetch on window
   * focus) make a return visit reuse what it already has. Keyed on the filter
   * as well, so switching reviewers is a different cache entry rather than a
   * reason to discard the current one.
   */
  const queryClient = useQueryClient()
  // Disabled without a cycle rather than resolving [], now that the member
  // home reads this key too (lib/queries.ts).
  const queueLoad = useQuery({
    ...pairwiseQueueQuery(cycle?.id, user.id, role, targetReviewerId),
    enabled: !!cycle,
  })
  const { data, isLoading, dataUpdatedAt } = queueLoad

  /**
   * Submitted choices waiting on the server, keyed by comparison id.
   *
   * A choice has to read as submitted before the write lands. The obvious shape
   * for that is a full copy of the queue in state, seeded from the server copy
   * by an effect — and that is what this was, which a cached queue breaks in
   * two ways. The copy starts empty while `data` is already present, so the
   * first frame says "no comparisons assigned" to a reviewer who just came
   * back; and the copy is not scoped to the query key, so an admin toggling
   * `showOnlyMine` back to a cached entry renders the *other* filter's queue
   * until the effect catches up.
   *
   * A patch per comparison has neither problem: there is one source of truth
   * for which pairs exist (the server copy, whichever filter it is for) and the
   * patch applies to the pair it was made for and to nothing else.
   *
   * Nothing invalidates this queue's key on submit, deliberately — re-fetching
   * every essay in the queue to learn one timestamp is the cost this screen is
   * trying not to pay. So the patch IS the record of the submission until a
   * refetch happens for its own reasons.
   */
  const [patches, setPatches] = useState<Map<string, SubmittedPatch>>(new Map())
  // Held here, not in the pane: by the time a save fails the reviewer is on the
  // next pair, and the pane that sent it is gone.
  const [failures, setFailures] = useState<Map<string, FailedChoice>>(new Map())

  // Same key the roster and the other screens use (lib/queries.ts), so this is
  // usually already in the cache by the time a reviewer reaches this page.
  const { data: users } = useQuery(usersQuery())
  const userById = useMemo(
    () => new Map((users ?? []).map((u) => [u.id, u])),
    [users],
  )

  const queue = useMemo(() => {
    const rows = data ?? []
    if (patches.size === 0) return rows
    return rows.map((item) => {
      const patch = patches.get(item.comparison.id)
      // A response newer than the patch has the submission in it (or a change
      // made elsewhere, which should win), so the patch stops applying.
      if (!patch || patch.against !== dataUpdatedAt) return item
      const { against: _against, ...fields } = patch
      return { ...item, comparison: { ...item.comparison, ...fields } }
    })
  }, [data, dataUpdatedAt, patches])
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
    const now = new Date().toISOString()
    const existing = queue.find((item) => item.comparison.id === submission.comparisonId)

    // 1. Optimistically mark this one comparison submitted
    const patch: SubmittedPatch = {
      winner_application_id: submission.winnerApplicationId,
      reason_tags: submission.reasonTags,
      notes: submission.notes,
      // A re-submission keeps the original timestamp, as this screen has always
      // done: changing a recorded choice is allowed (canSubmit does not exclude
      // a submitted pair) and does not make it a new submission.
      submitted_at: existing?.comparison.submitted_at ?? now,
      against: dataUpdatedAt,
    }
    setPatches((curr) => new Map(curr).set(submission.comparisonId, patch))
    setFailures((curr) => {
      const next = new Map(curr)
      next.delete(submission.comparisonId)
      return next
    })

    // 2. Immediate celebration & advance to next pair (0ms perceived latency)
    //
    // goNext reads the queue, and `patches` won't be applied until the next
    // render, so hand it the patched snapshot or it would pick the pair just
    // submitted as the next unfinished one.
    const { against: _against, ...fields } = patch
    const nextQueue = queue.map((item) =>
      item.comparison.id === submission.comparisonId
        ? { ...item, comparison: { ...item.comparison, ...fields } }
        : item,
    )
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
      // Mark every cached queue for this cycle stale WITHOUT refetching it
      // (refetchType: 'none'). The patch above is this screen's record of the
      // submission, but it lives in component state and dies on unmount — so a
      // reviewer who left and came back within staleTime was shown the cached
      // pre-submission queue, with the pair they just judged unfinished again.
      // Stale means the next mount refetches; the screen in use refetches nothing.
      if (cycle) {
        queryClient.invalidateQueries({ queryKey: ['pairwise-queue', cycle.id], refetchType: 'none' })
      }
    } catch (err) {
      // Drop just this patch; other submissions in flight keep theirs. The
      // reviewer stays on the pair they have moved to, and is told which one
      // didn't save: changing pairs under them could land a click on the wrong
      // candidate.
      setPatches((curr) => {
        const next = new Map(curr)
        next.delete(submission.comparisonId)
        return next
      })
      setFailures((curr) =>
        new Map(curr).set(submission.comparisonId, {
          winnerId: submission.winnerApplicationId,
          message: err instanceof Error ? err.message : 'Unable to submit this comparison.',
        }),
      )
    }
  }

  // isLoading, not isFetching: a background refresh of a queue we already have
  // should not replace the pair on screen with a spinner mid-review. (Not
  // isPending either, which stays true for a disabled query.)
  if (isLoading) {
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

  if (failedLoads([queueLoad]).length > 0) {
    return (
      <Card>
        <LoadError title="Couldn't load your comparisons" onRetry={() => void queueLoad.refetch()} />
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

  const failedElsewhere = queue.flatMap((item, index) =>
    failures.has(item.comparison.id) && item.comparison.id !== selected.comparison.id
      ? [{ id: item.comparison.id, pair: index + 1 }]
      : [],
  )

  return (
    <div className="space-y-6">
      {failedElsewhere.length > 0 && (
        <div
          role="alert"
          className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/30 bg-danger-bg px-5 py-3 text-sm text-danger-fg shadow-sm"
        >
          <span>
            {failedElsewhere.length === 1
              ? `Your choice on pair ${failedElsewhere[0].pair} didn’t save.`
              : `Your choices on pairs ${failedElsewhere.map((f) => f.pair).join(', ')} didn’t save.`}
          </span>
          <Button variant="secondary" size="sm" onClick={() => setSelectedId(failedElsewhere[0].id)}>
            Go to pair {failedElsewhere[0].pair}
          </Button>
        </div>
      )}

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
          failure={failures.get(selected.comparison.id)}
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

      {/* Mid-round morale. This screen is where a reviewer spends most of a
          round, so the reward lands here, halfway down a full queue. It gates
          the page until collected: that is the point, not an oversight. */}
      <EarnedEasterEgg
        image={lilhariImg}
        imageAlt="Lahari"
        completed={completed}
        isOwnQueue={targetReviewerId === user.id}
        storageKey={eggSeenKey(cycle.id, user.id)}
        heading={`${EGG_THRESHOLD} comparisons down`}
        subheading="Tap the egg to keep going"
        title="Mid round check in"
        message="Still comparing? Lahari is proud of you. Keep going 🫶"
      />
    </div>
  )
}

function ComparisonPane({
  item,
  failure,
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
  failure: FailedChoice | undefined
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
  // Null until the reviewer picks here. The pane is keyed by comparison, so
  // each pair starts from its own unsaved or saved choice.
  const [picked, setPicked] = useState<string | null>(null)
  const winnerId = picked ?? failure?.winnerId ?? item.comparison.winner_application_id
  const [saving, setSaving] = useState(false)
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

  const submitted = item.comparison.submitted_at !== null
  const canSubmit = winnerId !== null && !saving && !isParentCelebrating && isMine && cycle?.current_phase === 'grading'
  const poolLabel = getPairComparisonLabel(item)

  async function save() {
    if (!winnerId) return
    setSaving(true)
    try {
      await onSubmitChoice({
        comparisonId: item.comparison.id,
        winnerApplicationId: winnerId,
        reasonTags: item.comparison.reason_tags ?? [],
        notes: item.comparison.notes ?? '',
        pool: item.comparison.pool,
      })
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
              onSelect={() => setPicked(item.application_a.id)}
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
              onSelect={() => setPicked(item.application_b.id)}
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
          {failure && (
            <p role="alert" className="mt-1 text-sm font-medium text-danger">
              This choice didn’t save. {failure.message}
            </p>
          )}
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
                  {COHORT_ORDER.map((cohort) => (
                    <option key={cohort} value={cohort}>
                      {GRADE_COHORT_LABELS[cohort]}
                    </option>
                  ))}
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
 * The Application Rubric (Application_RubricF26), tightened for this screen.
 *
 * The document is a reference: organised by category, unordered within each,
 * and deliberately thorough. This screen uses it as an instrument — one
 * reviewer applies it a few hundred times under time pressure — so the same
 * content is reshaped around the decision being made.
 *
 * Three changes from the document, all agreed with the officers:
 *
 *   - Formatting was stated six times across the categories, which reads as
 *     emphasis rather than repetition. It is stated once on each side now.
 *   - Half the red flags were the priorities negated ("doesn't follow basic
 *     format" is the absence of "followed our format"). AGAINST now carries
 *     only what a weak FOR would not already tell you.
 *   - FOR is held in rough priority order. It is rendered as a plain list, so
 *     the order is a convention among whoever edits this file rather than
 *     something a reviewer can see; the document gives no weighting either.
 *
 * Pass/fail bars are separated from comparative evidence: a bar is checked once
 * per application, a gradient is weighed against the other one, and mixing them
 * made both harder to apply.
 *
 * Kept as a constant rather than seeded into `rubric_bands` because round
 * config has no admin editor — every /api/scoring route is a GET — so the
 * wording changes by deploy either way, and this keeps it in one obvious file.
 */
const RUBRIC_FOR: string[] = [
  'A solid professional experience, or several okay ones.',
  'Leadership and initiative: things they started or ran, not just joined.',
  'Quantified bullet points.',
  'Specific interest in TBG: events attended, people named, details only an attendee would know.',
  'Used a question to show something they actually care about.',
  'Multiple clubs or sports.',
  'Clean, professional resume formatting.',
]

const RUBRIC_AGAINST: string[] = [
  'Very broad resume points that probably mean they did nothing.',
  'Using the wrong club name.',
  'Cookie-cutter, or evidently AI.',
  "Didn't meet the minimum response length.",
]

/** Checked once per application. Not a comparison. */
const GPA_THRESHOLDS: string[] = [
  '4.0+ high school unweighted',
  '3.7+ business',
  '3.5+ STEM',
]

/** Guidance that applies to one grade rather than to every applicant. */
const GRADE_GUIDANCE: { heading: string; for: string[]; against?: string[] }[] = [
  {
    heading: 'Freshmen',
    for: [
      'Made the most out of their time in high school.',
      "Doesn't necessarily have to be an internship, but they did what they were passionate about and seem intelligent enough to contribute to the club positively.",
    ],
  },
  {
    heading: 'Sophomore+',
    for: [
      'Consulting. We are a consulting club at the end of the day.',
      'Has established themselves at UCLA, with minimal things from high school.',
      'Had some sort of experience over the summer.',
    ],
    against: [
      'No business involvement.',
      'In a finance club.',
      'Very evidently going into CS.',
      'Does not have an internship or substantial experience during their time at college.',
    ],
  },
]

/**
 * The ✓ For / ✕ Against heading.
 *
 * Shared by the general lists and the per-grade ones so the two cannot drift:
 * a grade's For means the same thing as the general For, and looking different
 * would imply it did not.
 */
function ToneHeading({ tone }: { tone: 'for' | 'against' }) {
  const isFor = tone === 'for'
  return (
    <div className="flex items-baseline gap-2">
      <span
        className={`flex h-5 w-5 shrink-0 items-center justify-center self-center rounded-md text-xs font-bold text-white ${
          isFor ? 'bg-emerald-600' : 'bg-rose-600'
        }`}
      >
        {isFor ? '✓' : '✕'}
      </span>
      <h4 className={`text-sm font-semibold ${isFor ? 'text-emerald-800' : 'text-rose-800'}`}>
        {isFor ? 'For' : 'Against'}
      </h4>
    </div>
  )
}

/** The guidelines panel. Same slide-over the comparison queue uses. */
function ReviewGuidelinesDrawer({ onClose }: { onClose: () => void }) {
  return (
    <GuidanceDrawer
      title="Application rubric"
      label="Application review rubric"
      className="max-w-lg"
      onClose={onClose}
    >
      <GroupHeading label="General guidance" />

      <div className="divide-y divide-slate-100">
        <section className="px-6 py-4">
          <ToneHeading tone="for" />
          <GuidanceList points={RUBRIC_FOR} tone="for" />
        </section>

        <section className="px-6 py-4">
          <ToneHeading tone="against" />
          <GuidanceList points={RUBRIC_AGAINST} tone="against" />
        </section>
      </div>

      <GroupHeading label="GPA and response guidance" />

      <div className="divide-y divide-slate-100">
        <section className="px-6 py-4">
          <h3 className="text-sm font-semibold text-slate-900">Clears the bar</h3>
          <GuidanceList points={['Meets the minimum response length.']} tone="bar" />
          <p className="mt-3 text-xs font-semibold text-slate-900">GPA:</p>
          <GuidanceList points={GPA_THRESHOLDS} tone="bar" />
        </section>
      </div>

      <GroupHeading label="Grade specific" />

      <div className="divide-y divide-slate-100">
        {GRADE_GUIDANCE.map((grade) => (
          <section key={grade.heading} className="px-6 py-4">
            <h3 className="text-sm font-semibold text-slate-900">{grade.heading}</h3>

            <div className="mt-3">
              <ToneHeading tone="for" />
              <GuidanceList points={grade.for} tone="for" />
            </div>

            {grade.against && (
              <div className="mt-4">
                <ToneHeading tone="against" />
                <GuidanceList points={grade.against} tone="against" />
              </div>
            )}
          </section>
        ))}
      </div>
    </GuidanceDrawer>
  )
}
