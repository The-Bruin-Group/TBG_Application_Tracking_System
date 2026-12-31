import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Link, useSearchParams } from 'react-router-dom'
import { claimPnmGroupReviews } from '../api/groups'
import { checkInTimes } from '../lib/makeups'
import {
  buildQueueGroups,
  groupProgress,
  hostedGroupToOpen,
  groupWindow,
  orderQueueByGroups,
  pickNextGroup,
} from '../lib/gradingQueue'
import { failedLoads } from '../lib/failedLoads'
import { failedDrafts, subscribeHeldDrafts } from '../lib/heldDrafts'
import { useAuthedSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import type { GradeCategory, Review, RubricBand, Stage } from '../types'
import { ROUND_CONFIG, STAGE_LABELS, isComplete } from '../types'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  attendanceQuery,
  bookedInterviewsQuery,
  gradingQueueQuery,
  groupsQuery,
  myReviewsQuery,
  roundCategoriesQuery,
  rubricBandsQuery,
} from '../lib/queries'
import { interviewShortTime, ownInterviewsFirst } from '../lib/interviews'
import { Button, Card, EmptyState, LoadError, SectionHeading, Spinner } from '../components/ui'
import { ArrowRightIcon } from '../components/icons'
import {
  GradingPane,
  GroupList,
  GroupNoteCard,
  GroupPicker,
  GroupScoresheet,
  QueuePanel,
  type QueueGroup,
} from '../components/grading'

/** The two parts of Showcase & Final Round, each with its own rubric and reviews. */
const PARTS: { stage: Stage; label: string; param: string | null }[] = [
  { stage: 'group_showcase', label: 'Showcase', param: null },
  { stage: 'final_round', label: 'Interviews', param: 'interviews' },
]

/**
 * Grading. Showcase & Final Round is graded in two parts, chosen in
 * `?part=`; every other round is just itself.
 */
export default function GradingScreen() {
  const { cycle } = useCycle()
  const [searchParams] = useSearchParams()
  // Elements rather than props: what goes in the heading depends on what the
  // round below has loaded, which the heading itself does not wait for.
  const [progressSlot, setProgressSlot] = useState<HTMLElement | null>(null)
  const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null)

  const inParts = cycle?.current_stage === 'group_showcase'
  const part = PARTS.find((p) => p.param === searchParams.get('part')) ?? PARTS[0]
  const stage = inParts ? part.stage : (cycle?.current_stage ?? null)

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <SectionHeading
        title={stage ? `${stage === 'group_showcase' ? 'Showcase' : STAGE_LABELS[stage]} Grading` : 'Grading'}
        subtitle={<span ref={setProgressSlot} />}
        action={<div ref={setActionsSlot} />}
      />
      {inParts && (
        <nav aria-label="Part of the round" className="flex gap-1 border-b border-slate-300">
          {PARTS.map((p) => (
            <Link
              key={p.stage}
              to={p.param ? `/grade?part=${p.param}` : '/grade'}
              aria-current={p === part ? 'page' : undefined}
              className={`inline-flex h-11 items-center border-b-[3px] px-3.5 text-sm font-medium ${
                p === part ? 'border-selected text-slate-900' : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              {p.label}
            </Link>
          ))}
        </nav>
      )}
      {/* Keyed, so nothing chosen in one part carries into the other. */}
      <RoundGrading key={stage} stage={stage} progressSlot={progressSlot} actionsSlot={actionsSlot} />
    </div>
  )
}

/**
 * The grading surface, used by both members and admins.
 *
 * Scopes evaluation to the active recruitment cycle and round. Coffee Chat and
 * Group Showcase are graded one group at a time: the group lives in `?group=`,
 * is switched from the top-bar picker, and choosing one claims it.
 */
function RoundGrading({
  stage,
  progressSlot,
  actionsSlot,
}: {
  stage: Stage | null
  /** The heading's second line, and its buttons. */
  progressSlot: HTMLElement | null
  actionsSlot: HTMLElement | null
}) {
  const { user, role } = useAuthedSession()
  const { cycle } = useCycle()
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()

  const isGroupStage = stage === 'coffee_chat' || stage === 'group_showcase'
  const selectedGroupId = searchParams.get('group')

  const hasRound = !!cycle && !!stage

  /**
   * The queue, the grader's own reviews and the rubric, all cached
   * (lib/queries.ts) and shared with the member home's progress card.
   *
   * These were useAsync, so every visit refetched all four, and so did every
   * group switch — the queue carries a signed headshot URL per candidate. Now
   * a grader moving between groups, or between this sheet and the home
   * screen, reuses what was already loaded.
   *
   * A group round with no group chosen has no queue — there is no all-groups
   * view — so the read is DISABLED rather than resolving []: the null-group
   * key is the member home's whole-round queue, and an empty answer there
   * would zero its progress card. Loading flags are isLoading because a
   * disabled query is pending forever.
   */
  const needsQueue = !isGroupStage || selectedGroupId !== null
  const queueLoad = useQuery({
    ...gradingQueueQuery(cycle?.id, stage, user.id, role, selectedGroupId),
    enabled: hasRound && needsQueue,
  })
  const { data: apps, isLoading: loading } = queueLoad

  const reviewsLoad = useQuery({
    ...myReviewsQuery(user.id, stage),
    enabled: hasRound,
  })
  const { data: myReviews, isLoading: reviewsLoading } = reviewsLoad

  const categoriesLoad = useQuery({
    ...roundCategoriesQuery(cycle?.id, stage),
    enabled: hasRound,
  })
  const { data: rawCategories } = categoriesLoad

  const bandsLoad = useQuery({
    ...rubricBandsQuery(cycle?.id, stage),
    enabled: hasRound,
  })
  const { data: rawRubricBands } = bandsLoad

  // The real groups drawn on the server. Coffee Chat and Group Showcase are the
  // only rounds that have them; their size is chosen by an admin, so it must be
  // read rather than assumed.
  // Both shared with check-in and the group screen (lib/queries.ts). Disabled
  // rather than resolving [] outside a group round, so this screen never writes
  // an empty answer into a key the others read.
  const roundOpen = !!cycle && !!stage && isGroupStage
  const groupsLoad = useQuery({ ...groupsQuery(cycle?.id, stage), enabled: roundOpen })
  const { data: pnmGroups, isPending: groupsLoading, refetch: refetchGroups } = groupsLoad

  /**
   * Who is checked in, for the Not Present badge and the group submit rule.
   *
   * Admins check people in at the door while graders already have the sheet
   * open, so this one polls — but the interval, the pause while the tab is
   * hidden, and the refresh on coming back into view are all query options now
   * rather than a hand-rolled setInterval plus a visibilitychange listener and
   * a ref to dodge the stale closure. refetchOnWindowFocus is set here on
   * purpose: the app turns it off globally (main.tsx), and this is the one read
   * that genuinely wants it.
   *
   * Data is kept during a background refetch, so badges still don't flicker
   * between polls.
   */
  const { data: attendance } = useQuery({
    ...attendanceQuery(cycle?.id, stage),
    enabled: roundOpen,
    refetchInterval: cycle?.current_phase === 'grading' ? 30_000 : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
  })
  // Null until loaded: an empty set would read as "nobody came".
  const checkedInAppIds = useMemo(
    () => (attendance ? new Set(attendance.map((a) => a.application_id)) : null),
    [attendance],
  )
  const checkIns = useMemo(() => (attendance ? checkInTimes(attendance) : null), [attendance])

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

  // A save hands back the stored review; fold it into the cached entry rather
  // than refetching, so progress and the done count move without the screen
  // reloading under the grader's hands — and the member home, which reads the
  // same key, sees the new count without a fetch of its own.
  const patchReview = useCallback(
    (saved: Review) => {
      queryClient.setQueryData<Review[]>(myReviewsQuery(user.id, stage).queryKey, (prev) => {
        // Never start a list from one save: it would read as "nothing else is
        // scored". With nothing cached, the next visit loads the full list.
        if (!prev) return undefined
        const rest = prev.filter(
          (r) => !(r.application_id === saved.application_id && r.stage === saved.stage),
        )
        return [...rest, saved]
      })
      // The applicant drawer's copy of this candidate's reviews.
      queryClient.invalidateQueries({ queryKey: ['reviews', saved.application_id] })
    },
    [queryClient, user.id, stage],
  )

  const isDone = useCallback(
    (review: Review | null | undefined) =>
      !!review && review.submitted_at !== null && isComplete(review, categoryIds),
    [categoryIds],
  )

  // Final Round: who this grader is interviewing, soonest first. A failed read
  // only costs the ordering, so it never blocks grading.
  const { data: booked, isLoading: interviewsLoading } = useQuery({
    ...bookedInterviewsQuery(cycle?.id),
    enabled: hasRound && stage === 'final_round',
  })
  const ownInterviews = useMemo(
    () =>
      new Map(
        (booked?.interviews ?? [])
          .filter((i) => i.interviewers.some((p) => p.user_id === user.id))
          .map((i) => [
            i.application_id,
            `Your interview: ${interviewShortTime(i.starts_at)}`,
          ]),
      ),
    [booked, user.id],
  )

  const unorderedQueue = useMemo(() => {
    if (!stage) return []
    const rows = (apps ?? [])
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
        return { app, review, done: isDone(review), interview: ownInterviews.get(app.id) }
      })
    return ownInterviewsFirst(rows, [...ownInterviews.keys()])
  }, [apps, reviewFor, stage, isGroupStage, isDone, ownInterviews])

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
    () => groupProgress(isGroupStage ? pnmGroups : null, (id) => isDone(reviewFor.get(id)), user.id, checkIns),
    [isGroupStage, pnmGroups, reviewFor, isDone, user.id, checkIns],
  )
  const hostedGroupId = useMemo(() => hostedGroupToOpen(groups, Date.now()), [groups])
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
    if (selectedId || queue.length === 0 || interviewsLoading) return
    setSelectedId((queue.find((q) => !q.done) ?? queue[0]).app.id)
  }, [queue, selectedId, interviewsLoading])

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
      // Claiming creates this grader's assignments for the group, so any queue
      // cached for it (from browsing it read-only) is out of date.
      queryClient.invalidateQueries({ queryKey: ['grading-queue', cycle?.id, stage, user.id] })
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

  // Saves that failed after the grader had moved on. A candidate on screen says
  // so on their own card, so only the others are named here.
  const lostSaves = useSyncExternalStore(subscribeHeldDrafts, failedDrafts).filter(
    ({ owner }) =>
      owner.reviewerId === user.id &&
      // The round's other part counts too: nothing on screen shows it.
      (owner.stage === stage
        ? isGroupStage
          ? !queue.some((q) => q.app.id === owner.appId)
          : owner.appId !== selectedId
        : PARTS.some((p) => p.stage === stage) && PARTS.some((p) => p.stage === owner.stage)),
  )

  const lostSaveName = ({ name, owner }: (typeof lostSaves)[number]) =>
    owner.stage === stage ? name : `${name} (${PARTS.find((p) => p.stage === owner.stage)?.label})`

  if (loading || reviewsLoading || interviewsLoading || !cycle || !stage) {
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

  // Before anything that reads the lists: a review that failed to load looks
  // the same as one never written, and scoring over it would erase it.
  const failed = failedLoads([
    reviewsLoad,
    categoriesLoad,
    bandsLoad,
    ...(needsQueue ? [queueLoad] : []),
    ...(isGroupStage ? [groupsLoad] : []),
  ])
  if (failed.length > 0) {
    return (
      <Card>
        <LoadError
          title="Couldn't load your grading"
          onRetry={() => failed.forEach((load) => void load.refetch())}
        />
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
          <h2 className="text-xl font-semibold text-slate-900">
            Choose your {STAGE_LABELS[stage]} group
          </h2>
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
                ? `Draw the ${STAGE_LABELS[stage]} groups on the Groups page first.`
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
      {lostSaves.length > 0 && (
        <p role="alert" className="mb-4 rounded-xl border border-danger/30 bg-danger-bg px-5 py-3 text-sm font-medium text-danger-fg shadow-sm">
          Changes to {lostSaves.map(lostSaveName).join(', ')} haven&apos;t saved. Open{' '}
          {lostSaves.length === 1 ? 'that candidate' : 'each candidate'} again to retry, before closing this tab.
        </p>
      )}
      {groupComplete && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-success/30 bg-success-bg px-5 py-3 text-xs text-success-fg shadow-sm">
          <div className="flex items-center gap-2">
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-success-solid text-white font-semibold text-xs">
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
          checkedInAppIds={checkedInAppIds}
          stage={stage}
          reviewerId={user.id}
          groupLabel={activeGroupLabel ?? 'Group'}
          categories={categories}
          bands={rubricBands}
          rubricTitle={`${STAGE_LABELS[stage]} Rubric`}
          noteFields={noteFields}
          groupNote={
            stage === 'group_showcase' && selectedGroupId ? (
              <GroupNoteCard userId={user.id} groupId={selectedGroupId} disabled={cycle.current_phase !== 'grading'} />
            ) : null
          }
          disabled={cycle.current_phase !== 'grading'}
          onSaved={patchReview}
          renderGroupPicker={(stretch) => (
            <GroupPicker
              groups={groups}
              selectedGroupId={selectedGroupId}
              onChoose={chooseGroup}
              showManageLink={role === 'admin'}
              stretch={stretch}
            />
          )}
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
      {progressSlot &&
        createPortal(
          `${queue.filter((q) => q.done).length} of ${queue.length} interviews submitted · saves as you go`,
          progressSlot,
        )}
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
          actionsSlot={actionsSlot}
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
