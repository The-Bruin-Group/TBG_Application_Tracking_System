import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { listGradingQueue, listReviewsForReviewer } from '../api/reviews'
import { claimPnmGroupReviews, listPnmGroups, type PnmGroup } from '../api/groups'
import {
  buildQueueGroups,
  groupProgress,
  groupWindow,
  orderQueueByGroups,
  pickNextGroup,
} from '../lib/gradingQueue'
import { getRoundCategories, getRubricBands, type RoundCategory, type RubricBand as ScoringRubricBand } from '../api/scoring'
import { useAuthedSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import type { Application, Review, RubricBand } from '../types'
import { ROUND_CONFIG, STAGE_LABELS, isComplete } from '../types'
import { useAsync } from '../components/useAsync'
import { useTopBarActions } from '../components/topbar'
import { Button, Card, EmptyState, Spinner } from '../components/ui'
import { ArrowRightIcon } from '../components/icons'
import {
  GradingPane,
  GroupList,
  GroupPicker,
  GroupScoresheet,
  QueuePanel,
  isLiveRound,
  type GradeCategory,
  type NoteField,
  type QueueGroup,
} from '../components/grading'

export type { GradeCategory, NoteField }

/**
 * The grading surface, used by both members and admins.
 *
 * Scopes evaluation to the active recruitment cycle and round. Coffee Chat and
 * Group Showcase are graded one group at a time: the group lives in `?group=`,
 * is switched from the top-bar picker, and choosing one claims it.
 */
export default function GradingScreen() {
  const { user, role } = useAuthedSession()
  const { cycle } = useCycle()
  const [searchParams, setSearchParams] = useSearchParams()

  const stage = cycle?.current_stage ?? null
  const isGroupStage = stage === 'coffee_chat' || stage === 'group_showcase'
  const selectedGroupId = searchParams.get('group')

  // A group round with no group chosen has no queue — there is no all-groups
  // view — so skip the fetch rather than load the whole round.
  const needsQueue = !isGroupStage || selectedGroupId !== null
  const { data: apps, loading } = useAsync<Application[]>(
    () =>
      cycle && stage && needsQueue
        ? listGradingQueue(cycle.id, stage, user.id, role, selectedGroupId)
        : Promise.resolve([]),
    [cycle?.id, stage, user.id, role, selectedGroupId, needsQueue],
  )

  const {
    data: myReviews,
    loading: reviewsLoading,
    setData: setMyReviews,
  } = useAsync<Review[]>(
    () => (cycle && stage ? listReviewsForReviewer(user.id, stage) : Promise.resolve([])),
    [cycle?.id, stage, user.id],
  )

  const { data: rawCategories } = useAsync<RoundCategory[]>(
    () => (cycle && stage ? getRoundCategories(cycle.id, stage) : Promise.resolve([])),
    [cycle?.id, stage],
  )

  const { data: rawRubricBands } = useAsync<ScoringRubricBand[]>(
    () => (cycle && stage ? getRubricBands(cycle.id, stage) : Promise.resolve([])),
    [cycle?.id, stage],
  )

  // The real groups drawn on the server. Coffee Chat and Group Showcase are the
  // only rounds that have them; their size is chosen by an admin, so it must be
  // read rather than assumed.
  const {
    data: pnmGroups,
    loading: groupsLoading,
    refetch: refetchGroups,
  } = useAsync<PnmGroup[]>(
    () => (cycle && stage && isGroupStage ? listPnmGroups(cycle.id, stage) : Promise.resolve([])),
    [cycle?.id, stage, isGroupStage],
  )

  const categories: GradeCategory[] = useMemo(() => {
    return (rawCategories ?? []).map((c) => ({ id: c.key, label: c.label }))
  }, [rawCategories])

  const rubricBands: RubricBand[] = useMemo(() => {
    return (rawRubricBands ?? []).map((b) => ({
      score: b.score,
      title: b.title,
      detail: b.detail,
    }))
  }, [rawRubricBands])

  const categoryIds = useMemo(() => categories.map((c) => c.id), [categories])
  const noteFields = stage ? ROUND_CONFIG[stage]?.noteFields ?? [] : []

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [queueOpen, setQueueOpen] = useState(false)
  const [nextBusy, setNextBusy] = useState(false)
  const [nextError, setNextError] = useState<string | null>(null)

  const reviewFor = useMemo(() => {
    const map = new Map<string, Review>()
    if (!stage) return map
    for (const review of myReviews ?? []) {
      if (review.stage === stage) map.set(review.application_id, review)
    }
    return map
  }, [myReviews, stage])

  // A save hands back the stored review; fold it in rather than refetching, so
  // progress and the done count move without the screen reloading under the
  // grader's hands.
  const patchReview = useCallback(
    (saved: Review) => {
      setMyReviews((prev) => {
        const rest = (prev ?? []).filter(
          (r) => !(r.application_id === saved.application_id && r.stage === saved.stage),
        )
        return [...rest, saved]
      })
    },
    [setMyReviews],
  )

  const isDone = useCallback(
    (review: Review | null | undefined) =>
      !!review && review.submitted_at !== null && isComplete(review, categoryIds),
    [categoryIds],
  )

  const unorderedQueue = useMemo(() => {
    if (!stage) return []
    return (apps ?? [])
      .filter((app) => {
        if (stage === 'final_round') {
          return app.stage === 'group_showcase' || app.stage === 'final_round'
        }
        // Group rounds are scoped by the draw, which `listGradingQueue` has
        // already applied — re-filtering on the candidate's current stage here
        // silently dropped anyone advanced out of the round, so a group of five
        // rendered as two with nothing to say the other three existed.
        if (isGroupStage) return true
        return app.stage === stage
      })
      .map((app) => {
        const review = reviewFor.get(app.id) ?? null
        return { app, review, done: isDone(review) }
      })
  }, [apps, reviewFor, stage, isGroupStage, isDone])

  const queueGroups: QueueGroup[] | null = useMemo(
    () => buildQueueGroups(isGroupStage ? pnmGroups : null, unorderedQueue),
    [isGroupStage, pnmGroups, unorderedQueue],
  )

  const queue = useMemo(
    () => orderQueueByGroups(queueGroups, unorderedQueue),
    [queueGroups, unorderedQueue],
  )

  // Every group in the round with your progress through it. Built from the
  // full group list: the queue only ever holds the one selected group.
  const groups = useMemo(
    () => groupProgress(isGroupStage ? pnmGroups : null, (id) => isDone(reviewFor.get(id)), user.id),
    [isGroupStage, pnmGroups, reviewFor, isDone, user.id],
  )
  const hostedGroupId = groups.find((g) => g.hosting)?.id ?? null
  const activeGroupLabel = groups.find((g) => g.id === selectedGroupId)?.label ?? null

  const doneCount = queue.filter((q) => q.done).length

  // Arriving with no group chosen: open the one you already host, if any.
  useEffect(() => {
    if (isGroupStage && !selectedGroupId && hostedGroupId) {
      setSearchParams({ group: hostedGroupId }, { replace: true })
    }
  }, [isGroupStage, selectedGroupId, hostedGroupId, setSearchParams])

  // A different group is a different queue: start again from its first
  // ungraded candidate, whichever way the URL changed (picker, back button).
  useEffect(() => {
    setSelectedId(null)
    setNextError(null)
  }, [selectedGroupId])

  useEffect(() => {
    if (selectedId || queue.length === 0) return
    setSelectedId((queue.find((q) => !q.done) ?? queue[0]).app.id)
  }, [queue, selectedId])

  const groupComplete = isGroupStage && queue.length > 0 && doneCount === queue.length

  // A new candidate starts at the top. GradingPane remounts per candidate but
  // the page (AppLayout's <main>) keeps its scroll, so on a phone "Submit &
  // next" used to land you at the bottom of the next person's rubric. Only when
  // you are already scrolled past the pane, and to the very top, so the banners
  // above it (grading locked, group complete) are never scrolled away.
  const paneTopRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const pane = paneTopRef.current
    const page = pane?.closest('main')
    if (pane && page && pane.getBoundingClientRect().top < page.getBoundingClientRect().top) {
      page.scrollTo({ top: 0 })
    }
  }, [selectedId])

  // Finishing the group's last candidate leaves you at the bottom of their
  // rubric; bring up the banner that offers the next group.
  useEffect(() => {
    if (groupComplete) paneTopRef.current?.closest('main')?.scrollTo({ top: 0, behavior: 'smooth' })
  }, [groupComplete])

  /**
   * Claim a group and open it. Claiming makes you one of its hosts and gives
   * you an assignment for each of its candidates — the same as choosing it on
   * the Groups screen. Outside setup and grading the server refuses claims, so
   * there the group opens read-only instead. Throws on a failed claim; the
   * caller shows the message.
   */
  async function chooseGroup(groupId: string) {
    const hosting = groups.find((g) => g.id === groupId)?.hosting ?? false
    const canClaim = cycle?.current_phase === 'setup' || cycle?.current_phase === 'grading'
    if (canClaim && !hosting) {
      await claimPnmGroupReviews(groupId)
      refetchGroups()
    }
    setSearchParams({ group: groupId })
  }

  async function goToGroup(groupId: string) {
    setNextBusy(true)
    setNextError(null)
    try {
      await chooseGroup(groupId)
    } catch (err) {
      setNextError(err instanceof Error ? err.message : 'Could not open that group.')
    } finally {
      setNextBusy(false)
    }
  }

  const isMember = role === 'member'

  useTopBarActions(
    // The final round has nothing up here: no group picker, no Queue button (an
    // interview round), and no done counter — its candidate bar, with "Pick
    // Candidate", is at the top of the grading pane.
    () => stage === 'final_round' ? null : (
      <>
        {isGroupStage && selectedGroupId && groups.length > 0 && (
          <GroupPicker
            groups={groups}
            selectedGroupId={selectedGroupId}
            onChoose={chooseGroup}
            showManageLink={role === 'admin'}
          />
        )}
        {queue.length > 0 && (
          <>
            {!isLiveRound(stage) && (
              <button
                onClick={() => setQueueOpen(true)}
                className="flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                <span>Queue</span>
                <span className="rounded bg-slate-100 px-1.5 py-0.2 text-xs font-semibold text-slate-600">
                  {queue.length}
                </span>
              </button>
            )}
            <span
              className="flex h-11 w-11 shrink-0 flex-col items-center justify-center rounded-full border-2 border-bruin-600 text-bruin-700"
              title={`${doneCount} of ${queue.length} submitted`}
            >
              <span className="text-sm font-bold leading-none">{doneCount}</span>
              <span className="text-[8px] font-semibold uppercase tracking-wide">done</span>
            </span>
          </>
        )}
      </>
    ),
    // The picker's list and chooseGroup close over these — leave one out and
    // the top bar keeps showing the progress and hosting of an older render.
    [doneCount, queue.length, isMember, stage, isGroupStage, selectedGroupId, groups, role, cycle?.current_phase],
  )

  if (loading || reviewsLoading || !cycle || !stage) {
    return (
      <Card>
        <Spinner label="Loading grading queue" />
      </Card>
    )
  }

  if (stage === 'decision') {
    return (
      <Card className="p-6">
        <EmptyState
          title="Decision round is in progress"
          hint="All interview evaluations are complete. Final acceptance offers and decisions happen on the Applicants screen."
        />
        <div className="mt-4 flex justify-center">
          <Link to="/applicants">
            <Button>Go to applicants <ArrowRightIcon /></Button>
          </Link>
        </div>
      </Card>
    )
  }

  if (stage === 'application' && role === 'member') {
    return (
      <Card className="p-6">
        <EmptyState
          title="Resume screening uses Pairwise Comparison"
          hint="First-round applications are evaluated head-to-head on the Compare screen."
        />
        <div className="mt-4 flex justify-center">
          <Link to="/compare">
            <Button>Go to comparisons <ArrowRightIcon /></Button>
          </Link>
        </div>
      </Card>
    )
  }

  if (isGroupStage && (!selectedGroupId || queue.length === 0)) {
    // Hold the spinner while the groups load, or while the effect above is
    // about to open the group you host — otherwise the list flashes first.
    if (groupsLoading || (!selectedGroupId && hostedGroupId)) {
      return (
        <Card>
          <Spinner label="Loading groups" />
        </Card>
      )
    }

    return (
      <Card className="mx-auto max-w-xl overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-4">
          <h1 className="font-display text-lg font-semibold tracking-tight text-slate-900">
            Choose your {STAGE_LABELS[stage]} group
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {selectedGroupId
              ? 'That group has no candidates to grade — it may have been redrawn. Pick another.'
              : 'Choosing a group makes you one of its hosts and loads its candidates here.'}
          </p>
        </div>
        {groups.length === 0 ? (
          <EmptyState
            title="No groups have been drawn yet"
            hint={
              role === 'admin'
                ? `Draw the ${STAGE_LABELS[stage]} groups on the Groups screen first.`
                : `Groups appear here once an admin draws them for ${STAGE_LABELS[stage]}.`
            }
            cta={
              role === 'admin' && (
                <Link to="/groups">
                  <Button>Go to groups <ArrowRightIcon /></Button>
                </Link>
              )
            }
          />
        ) : (
          <GroupList groups={groups} selectedGroupId={selectedGroupId} onChoose={chooseGroup} />
        )}
      </Card>
    )
  }

  if (queue.length === 0) {
    return (
      <Card className="p-6">
        <EmptyState
          title={`No candidates to grade in ${STAGE_LABELS[stage]}`}
          hint={
            stage === 'final_round'
              ? 'No candidates are in the final round gate. Advance candidates in Deliberation to grade them here.'
              : role === 'admin'
                ? 'No candidates are sitting in this stage right now. Advance candidates from the previous round on the Applicants screen.'
                : 'Candidates will appear here once an admin assigns them to your interview queue.'
          }
        />
      </Card>
    )
  }

  const nextGroup = groupComplete
    ? groups.find((g) => g.id === pickNextGroup(groups, selectedGroupId)) ?? null
    : null

  const banners = (
    <>
      {groupComplete && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-success/30 bg-success-bg px-5 py-3 text-xs text-success-fg shadow-sm">
          <div className="flex items-center gap-2">
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-success text-white font-bold text-[10px]">
              ✓
            </span>
            <span className="font-semibold text-success-fg">
              All {queue.length} applicants in {activeGroupLabel ?? 'this group'} have been evaluated!
            </span>
          </div>
          {nextGroup && (
            <button
              type="button"
              onClick={() => goToGroup(nextGroup.id)}
              disabled={nextBusy}
              className="inline-flex min-h-9 items-center gap-1 font-semibold text-success-fg underline underline-offset-2 hover:text-success disabled:cursor-wait disabled:opacity-60"
            >
              {nextBusy ? 'Joining…' : `Next: ${nextGroup.label}`} <ArrowRightIcon className="h-3 w-3" />
            </button>
          )}
          {nextError && <p role="alert" className="w-full font-medium text-danger-fg">{nextError}</p>}
        </div>
      )}
      {cycle && cycle.current_phase !== 'grading' && (
        <div className="mb-4 flex items-center gap-2 rounded-xl border border-warning/30 bg-warning-bg px-5 py-3 text-sm font-medium text-warning-fg shadow-sm">
          <span>Grading is locked for this round (Phase: {cycle.current_phase}).</span>
        </div>
      )}
    </>
  )

  // Group rounds grade the whole group at once — no one candidate is "selected".
  if (isGroupStage) {
    return (
      <div ref={paneTopRef}>
        {banners}
        <GroupScoresheet
          key={selectedGroupId}
          rows={queue}
          stage={stage}
          reviewerId={user.id}
          groupLabel={activeGroupLabel ?? 'Group'}
          categories={categories}
          bands={rubricBands}
          rubricTitle={`${STAGE_LABELS[stage]} Rubric`}
          noteFields={noteFields}
          disabled={cycle.current_phase !== 'grading'}
          onSaved={patchReview}
        />
      </div>
    )
  }

  const selected = queue.find((q) => q.app.id === selectedId) ?? queue[0]
  const selectedIndex = queue.findIndex((q) => q.app.id === selected.app.id)

  // Prev/next stay within the selected candidate's real group. With no groups
  // (or a candidate outside them) the whole queue is the window.
  const { start: groupStart, end: groupEnd } = groupWindow(queueGroups, queue, selected.app.id)

  function goNext(fromId: string) {
    const index = queue.findIndex((q) => q.app.id === fromId)
    const after = queue.slice(index + 1).find((q) => !q.done)
    const anywhere = queue.find((q) => !q.done && q.app.id !== fromId)
    const next = after ?? anywhere
    if (next) {
      setSelectedId(next.app.id)
    }
  }

  function step(delta: number) {
    const target = queue[selectedIndex + delta]
    if (target) setSelectedId(target.app.id)
  }

  return (
    <>
      {banners}

      <div ref={paneTopRef}>
        <GradingPane
          key={selected.app.id}
          app={selected.app}
          review={selected.review}
          reviewerId={user.id}
          stage={stage}
          categories={categories}
          guidance={rubricBands}
          noteFields={noteFields}
          isMember={isMember}
          onOpenQueue={() => setQueueOpen(true)}
          onQueuePrev={() => step(-1)}
          onQueueNext={() => step(1)}
          hasPrev={selectedIndex > groupStart}
          hasNext={selectedIndex < groupEnd - 1}
          queuePosition={selectedIndex + 1}
          queueLength={queue.length}
          onSaved={patchReview}
          onNext={() => goNext(selected.app.id)}
          disabled={cycle?.current_phase !== 'grading'}
        />
      </div>

      {queueOpen && (
        <QueuePanel
          queue={queue}
          stage={stage}
          groups={queueGroups}
          selectedId={selected.app.id}
          onSelect={(id) => {
            setSelectedId(id)
            setQueueOpen(false)
          }}
          onClose={() => setQueueOpen(false)}
        />
      )}
    </>
  )
}
