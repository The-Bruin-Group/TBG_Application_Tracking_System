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
import { GRADE_COHORT_LABELS, ROUND_PHASE_LABELS, type Cycle } from '../types'
import {
  Button,
  buttonClass,
  Card,
  Chip,
  Drawer,
  EmptyState,
  formatDate,
  linkClass,
  LoadError,
  Meter,
  SearchBox,
  SectionHeading,
  Spinner,
  Tag,
} from '../components/ui'
import { GroupHeading, GuidanceDrawer, GuidanceList } from '../components/GuidancePanel'
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon } from '../components/icons'
import PdfViewer from '../components/PdfViewer'
import { EarnedEasterEgg } from '../components/EasterEgg'
import { EGG_THRESHOLD, earnedEgg, eggSeenKey, finishEggSeenKey } from '../lib/easterEgg'
import lilhariImg from '../assets/lil-hari.jpg'
import ryan2Img from '../assets/ryan2.jpeg'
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
    return `${GRADE_COHORT_LABELS[cohortA]} pool`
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
  // Choices sent but not yet saved. A patch counts as submitted right away, so
  // the finishing egg waits for this to reach zero before it congratulates anyone.
  const [saving, setSaving] = useState(0)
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
  const egg = earnedEgg({ completed, total: queue.length, isOwnQueue: targetReviewerId === user.id })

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
    setSaving((n) => n + 1)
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
    } finally {
      setSaving((n) => n - 1)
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
        <EmptyState title="There’s no cycle running." />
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
                ? 'You can look through everyone’s pairs, or generate more.'
                : 'Generate comparison pairs from the Pairwise Generator screen to start reviewing.'
              : 'Assigned comparisons will appear here when an admin assigns them to you.'
          }
        />
        {role === 'admin' && (
          <div className="mt-4 flex justify-center gap-3">
            {showOnlyMine && (
              <Button variant="secondary" onClick={() => setShowOnlyMine(false)}>
                See everyone’s pairs
              </Button>
            )}
            <Link to="/rankings" className={buttonClass()}>
              Go to Pairwise Generator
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
          className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-danger-bg px-5 py-3 text-sm text-danger-fg shadow-sm"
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
        <p className="rounded-xl bg-warning-bg px-5 py-3 text-sm font-medium text-warning-fg">
          Grading is locked. This round is in {ROUND_PHASE_LABELS[cycle.current_phase]}.
        </p>
      )}

      <SectionHeading
        title="Compare Applications"
        subtitle={[
          `Comparison ${selectedIndex + 1} of ${queue.length}`,
          getPairComparisonLabel(selected),
          role === 'admin' &&
            `assigned to ${userById.get(selected.comparison.reviewer_id)?.full_name ?? 'someone unknown'}`,
          selected.comparison.submitted_at
            ? `submitted ${formatDate(selected.comparison.submitted_at)}`
            : 'pick the stronger one',
        ]
          .filter(Boolean)
          .join(' · ')}
        action={
          <div className="flex flex-wrap items-center gap-2">
            {role === 'admin' && <WhoseQueue mine={showOnlyMine} onChange={setShowOnlyMine} />}
            {/* What this round is judged on. A panel rather than inline text:
                it is read once or twice and then recalled. */}
            <Button variant="ghost" onClick={() => setGuidelinesOpen(true)}>
              Guidelines
            </Button>
            <Button variant="secondary" onClick={() => setQueueOpen(true)}>
              View queue
            </Button>
          </div>
        }
      />

      <div className="flex items-center gap-4 text-sm whitespace-nowrap text-slate-700">
        <Meter value={completed} total={queue.length} label={`${completed} of ${queue.length} done`} />
        <span className="tabular">
          {completed} of {queue.length} done
        </span>
      </div>

      {allCompleted && (
        <Card className="flex flex-wrap items-center justify-between gap-3 px-7 py-5">
          <p className="text-base font-semibold text-slate-900">All {queue.length} comparisons submitted</p>
          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={() => setQueueOpen(true)}>
              Review queue
            </Button>
            {role === 'admin' && (
              <Link to="/rankings" className={buttonClass()}>
                Pairwise Generator
              </Link>
            )}
          </div>
        </Card>
      )}

      <ComparisonPane
        key={selected.comparison.id}
        item={selected}
        failure={failures.get(selected.comparison.id)}
        hasPrev={selectedIndex > 0}
        hasNext={selectedIndex < queue.length - 1}
        onPrev={() => step(-1)}
        onNextPair={() => step(1)}
        isMine={selected.comparison.reviewer_id === user.id}
        isParentCelebrating={celebrating}
        cycle={cycle}
        onSubmitChoice={handleSubmitChoice}
      />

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
        earned={egg === 'halfway'}
        storageKey={eggSeenKey(cycle.id, user.id)}
        heading={`${EGG_THRESHOLD} comparisons down`}
        subheading="Tap the egg to keep going"
        title="Mid round check in"
        message="Still comparing? Lahari is proud of you. Keep going 🫶"
      />
      <EarnedEasterEgg
        image={ryan2Img}
        imageAlt="Ryan"
        earned={egg === 'finished' && saving === 0}
        storageKey={finishEggSeenKey(cycle.id, user.id)}
        heading={`All ${queue.length} comparisons done`}
        subheading="Tap the egg to celebrate"
        title="Congrats on Finishing."
        message="Here is a little reward 😉!"
      />
    </div>
  )
}

function ComparisonPane({
  item,
  failure,
  hasPrev,
  hasNext,
  onPrev,
  onNextPair,
  onSubmitChoice,
  isParentCelebrating,
  isMine,
  cycle,
}: {
  item: PairwiseComparisonQueueItem
  failure: FailedChoice | undefined
  hasPrev: boolean
  hasNext: boolean
  onPrev: () => void
  onNextPair: () => void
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
  const locked = cycle?.current_phase !== 'grading'
  const canSubmit = winnerId !== null && !saving && !isParentCelebrating && isMine && !locked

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
    <>
      {/* Mobile Tab Bar. Sticky offsets are measured inside <main>'s padding,
          and on phones that top padding is the strip the floating menu button
          sits in (AppLayout) — so the negative top pins the bar flush to the
          screen's top edge instead of 4rem down with the page showing above it.
          The menu button slides away as you scroll down, leaving it clear. */}
      {isMobile && (
        <div
          role="tablist"
          aria-label="Candidate"
          className="flex sticky -top-[calc(4rem+env(safe-area-inset-top))] z-20 -mx-4 border-b border-slate-200 bg-card px-4"
        >
          <button
            role="tab"
            aria-selected={activeTab === 'a'}
            aria-controls="candidate-pane-a"
            className={`flex-1 border-b-[3px] py-3 text-center text-sm font-medium ${activeTab === 'a' ? 'border-bruin-700 text-bruin-800' : 'border-transparent text-slate-600'}`}
            onClick={() => selectTab('a')}
          >
            Candidate 1
          </button>
          <button
            role="tab"
            aria-selected={activeTab === 'b'}
            aria-controls="candidate-pane-b"
            className={`flex-1 border-b-[3px] py-3 text-center text-sm font-medium ${activeTab === 'b' ? 'border-bruin-700 text-bruin-800' : 'border-transparent text-slate-600'}`}
            onClick={() => selectTab('b')}
          >
            Candidate 2
          </button>
        </div>
      )}

      {/* Side-by-side Candidate Cards */}
      <div className="grid gap-6 md:grid-cols-2">
        {paneRendered('a') && (
          <div
            id="candidate-pane-a"
            hidden={isMobile && activeTab !== 'a'}
          >
            <CandidateCard
              candidate={item.application_a}
              label="Candidate 1"
              selected={winnerId === item.application_a.id}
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
            />
          </div>
        )}
      </div>

      {/* Always on screen, however long the resumes run. The offset cancels the
          page's bottom padding, which sticky positions are measured inside. */}
      <div className="sticky -bottom-2 z-20 rounded-2xl bg-card px-4 py-3 shadow-lg ring-1 ring-slate-200 md:px-5">
        {failure && (
          <p role="alert" className="pb-3 text-sm font-medium text-danger-fg">
            This choice didn’t save. {failure.message}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
          <div className="flex items-center gap-1 max-md:order-2">
            <Button variant="ghost" className="px-3!" onClick={onPrev} disabled={!hasPrev || isParentCelebrating} aria-label="Previous pair">
              <ChevronLeftIcon />
              <span className="max-lg:hidden">Previous</span>
            </Button>
            <Button variant="ghost" className="px-3!" onClick={onNextPair} disabled={!hasNext || isParentCelebrating} aria-label="Next pair">
              <span className="max-lg:hidden">Next</span>
              <ChevronRightIcon />
            </Button>
          </div>

          <div role="group" aria-label="Who is stronger?" className="flex gap-2 max-md:order-1 max-md:w-full">
            {[item.application_a, item.application_b].map((candidate, i) => {
              const chosen = winnerId === candidate.id
              return (
                <button
                  key={candidate.id}
                  type="button"
                  aria-pressed={chosen}
                  onClick={() => setPicked(candidate.id)}
                  disabled={!isMine || locked}
                  className={`flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-full border px-5 text-sm font-semibold transition-colors disabled:cursor-not-allowed max-md:flex-1 max-md:px-2 ${
                    chosen
                      ? 'border-selected bg-selected text-white'
                      : 'border-slate-400 text-bruin-800 hover:bg-bruin-50 disabled:border-slate-300 disabled:text-slate-500'
                  }`}
                >
                  {chosen && <CheckIcon />}
                  Candidate {i + 1} is stronger
                </button>
              )
            })}
          </div>

          <Button onClick={save} disabled={!canSubmit} className="min-w-44 max-md:order-3">
            {!isMine
              ? 'Not assigned to you'
              : locked
                ? 'Grading is locked'
                : saving
                  ? 'Submitting…'
                  : isParentCelebrating
                    ? 'Recorded'
                    : submitted
                      ? 'Update choice'
                      : 'Submit & next pair'}
          </Button>
        </div>
      </div>
    </>
  )
}

function CandidateCard({
  candidate,
  label,
  selected,
}: {
  candidate: PairwiseApplicationSummary
  label: string
  selected: boolean
}) {
  const resumeUrl = resolveDocumentUrl(candidate.name_blocked_resume_url)

  return (
    <Card className={`h-full px-7 py-6 max-md:px-5 ${selected ? 'ring-2 ring-selected' : ''}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">{label}</h2>
          <p className="mt-0.5 text-sm text-slate-700">
            {GRADE_COHORT_LABELS[candidate.cohort]} · {candidate.major} ·{' '}
            {candidate.gpa === null ? 'GPA not reported' : `GPA ${candidate.gpa.toFixed(2)}`}
          </p>
        </div>
        {resumeUrl && (
          <a href={resumeUrl} target="_blank" rel="noreferrer" className={`mt-1 shrink-0 text-sm ${linkClass}`}>
            Open resume
          </a>
        )}
      </div>

      <PdfViewer
        key={candidate.id}
        url={candidate.name_blocked_resume_url}
        title={`${label}, name-blocked resume`}
        className="mt-5 w-full"
        syncStatus={candidate.name_blocked_resume_sync_status}
      />

      {candidate.responses?.map((resp, i) => (
        <div key={resp.prompt_id || i} className="mt-6">
          <h3 className="text-base font-semibold text-slate-900">{resp.prompt}</h3>
          <p className="mt-1 text-base whitespace-pre-wrap text-slate-700">{resp.answer}</p>
        </div>
      ))}
    </Card>
  )
}

/** Admins can look through everyone's pairs, not only their own. */
function WhoseQueue({ mine, onChange }: { mine: boolean; onChange: (mine: boolean) => void }) {
  return (
    <div role="group" aria-label="Whose comparisons" className="flex gap-2">
      <Chip on={mine} onClick={() => onChange(true)}>
        Mine
      </Chip>
      <Chip on={!mine} onClick={() => onChange(false)}>
        Everyone’s
      </Chip>
    </div>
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
      <div className="space-y-4 px-7 pt-6 pb-4">
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-xl font-semibold text-slate-900">Queue</h2>
            <p className="text-sm text-slate-600">
              {completed} of {queue.length} submitted
            </p>
          </div>
          <Button variant="ghost" size="sm" className="-mr-3" onClick={onClose}>
            Close
          </Button>
        </div>
        {role === 'admin' && <WhoseQueue mine={showOnlyMine} onChange={setShowOnlyMine} />}
        <SearchBox outlined label="Search pairs" value={searchQuery} onChange={setSearchQuery} placeholder="Search by code or reviewer" />
        <div className="grid grid-cols-2 gap-3 text-sm">
          <select
            aria-label="Year"
            value={selectedCohort}
            onChange={(e) => setSelectedCohort(e.target.value as GradeCohort | 'all')}
            className="h-10 rounded-lg border border-slate-400 bg-field px-3"
          >
            <option value="all">Every year</option>
            {COHORT_ORDER.map((cohort) => (
              <option key={cohort} value={cohort}>
                {GRADE_COHORT_LABELS[cohort]}
              </option>
            ))}
          </select>
          <select
            aria-label="Progress"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | 'open' | 'submitted')}
            className="h-10 rounded-lg border border-slate-400 bg-field px-3"
          >
            <option value="all">Done or not</option>
            <option value="open">To do</option>
            <option value="submitted">Submitted</option>
          </select>
        </div>
      </div>

      <div className="flex-1 space-y-1 overflow-y-auto px-4 pb-6">
        {filteredQueue.length === 0 ? (
          <p className="p-6 text-center text-sm text-slate-600">No pairs match. Try clearing the search or a filter.</p>
        ) : (
          filteredQueue.map((item) => {
            const active = item.comparison.id === selectedId
            const index = queue.findIndex((q) => q.comparison.id === item.comparison.id)
            return (
              <button
                key={item.comparison.id}
                ref={active ? selectedRef : undefined}
                type="button"
                aria-current={active ? 'true' : undefined}
                onClick={() => onSelect(item.comparison.id)}
                className={`flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-3 text-left text-sm transition-colors ${
                  active ? 'bg-bruin-100' : 'hover:bg-slate-50'
                }`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold text-slate-900">Pair {index + 1}</span>
                  <span className="block truncate text-xs text-slate-600">
                    {getPairComparisonLabel(item)}
                    {role === 'admin' && ` · ${userById.get(item.comparison.reviewer_id)?.full_name ?? 'Unknown reviewer'}`}
                  </span>
                </span>
                {item.comparison.submitted_at ? <Tag tone="good">Submitted</Tag> : <span className="text-xs text-slate-600">To do</span>}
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
        className={`flex h-5 w-5 shrink-0 items-center justify-center self-center rounded-md text-xs font-semibold text-white ${
          isFor ? 'bg-emerald-600' : 'bg-rose-600'
        }`}
      >
        {isFor ? '✓' : '✕'}
      </span>
      <h4 className={`text-sm font-semibold ${isFor ? 'text-success-fg' : 'text-danger-fg'}`}>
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
        <section className="px-7 py-4">
          <ToneHeading tone="for" />
          <GuidanceList points={RUBRIC_FOR} tone="for" />
        </section>

        <section className="px-7 py-4">
          <ToneHeading tone="against" />
          <GuidanceList points={RUBRIC_AGAINST} tone="against" />
        </section>
      </div>

      <GroupHeading label="GPA and response guidance" />

      <div className="divide-y divide-slate-100">
        <section className="px-7 py-4">
          <h3 className="text-sm font-semibold text-slate-900">Clears the bar</h3>
          <GuidanceList points={['Meets the minimum response length.']} tone="bar" />
          <p className="mt-3 text-xs font-semibold text-slate-900">GPA:</p>
          <GuidanceList points={GPA_THRESHOLDS} tone="bar" />
        </section>
      </div>

      <GroupHeading label="Grade specific" />

      <div className="divide-y divide-slate-100">
        {GRADE_GUIDANCE.map((grade) => (
          <section key={grade.heading} className="px-7 py-4">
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
