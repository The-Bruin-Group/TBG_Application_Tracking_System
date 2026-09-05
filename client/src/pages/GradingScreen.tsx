import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { listGradingQueue, listReviewsForReviewer } from '../api/reviews'
import { getRoundCategories, getRubricBands, type RoundCategory, type RubricBand as ScoringRubricBand } from '../api/scoring'
import { useAuthedSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import type { Application, Review, RubricBand } from '../types'
import { ROUND_CONFIG, STAGE_LABELS, isComplete } from '../types'
import { useAsync } from '../components/useAsync'
import { useTopBarActions } from '../components/topbar'
import { Button, Card, EmptyState, Spinner } from '../components/ui'
import { ArrowRightIcon, UsersIcon } from '../components/icons'
import { GROUP_SIZE, GradingPane, QueuePanel, isLiveRound, type GradeCategory, type NoteField } from '../components/grading'

export type { GradeCategory, NoteField }

/**
 * The grading surface, used by both members and admins.
 *
 * Scopes evaluation to the active recruitment cycle and round.
 */
export default function GradingScreen() {
  const { user, role } = useAuthedSession()
  const { cycle } = useCycle()
  const [searchParams] = useSearchParams()

  const stage = cycle?.current_stage ?? null
  const selectedGroupId = searchParams.get('group')

  const { data: apps, loading, refetch: refetchApps } = useAsync<Application[]>(
    () => (cycle && stage ? listGradingQueue(cycle.id, stage, user.id, role, selectedGroupId) : Promise.resolve([])),
    [cycle?.id, stage, user.id, role, selectedGroupId],
  )

  const {
    data: myReviews,
    loading: reviewsLoading,
    refetch: refetchReviews,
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

  const categories: GradeCategory[] = useMemo(() => {
    if (rawCategories && rawCategories.length > 0) {
      return rawCategories.map((c) => ({ id: c.key, label: c.label }))
    }
    // Fallbacks if no categories defined in database
    if (stage === 'application') {
      return [
        { id: 'resume', label: 'Resume & Accomplishments' },
      ]
    }
    if (stage === 'coffee_chat') {
      return [
        { id: 'motivation_fit', label: 'Motivation & fit' },
        { id: 'communication', label: 'Communication' },
        { id: 'curiosity', label: 'Curiosity & questions' },
      ]
    }
    if (stage === 'group_showcase') {
      return [
        { id: 'collaboration', label: 'Collaboration' },
        { id: 'problem_solving', label: 'Problem solving' },
        { id: 'communication', label: 'Communication' },
        { id: 'leadership', label: 'Leadership' },
      ]
    }
    if (stage === 'final_round') {
      return [
        { id: 'structure', label: 'Structure & framework' },
        { id: 'analysis', label: 'Analysis & quant' },
        { id: 'business_sense', label: 'Business acumen' },
        { id: 'communication', label: 'Communication & presence' },
      ]
    }
    return []
  }, [rawCategories, stage])

  const rubricBands: RubricBand[] = useMemo(() => {
    if (rawRubricBands && rawRubricBands.length > 0) {
      return rawRubricBands.map((b) => ({
        score: b.score,
        title: b.title,
        detail: b.detail,
      }))
    }
    return [
      { score: 5, title: 'High', detail: 'Exceeds all expectations with outstanding depth.' },
      { score: 4, title: 'High Maybe', detail: 'Solid execution, clear communication, above bar.' },
      { score: 3, title: 'Maybe', detail: 'Meets minimum criteria but lacks distinct standout qualities.' },
      { score: 2, title: 'Low Maybe', detail: 'Significant gaps in key competencies or preparation.' },
      { score: 1, title: 'Low', detail: 'Not ready for client engagements.' },
    ]
  }, [rawRubricBands])

  const categoryIds = useMemo(() => categories.map((c) => c.id), [categories])
  const noteFields = stage ? ROUND_CONFIG[stage]?.noteFields ?? [] : []

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [queueOpen, setQueueOpen] = useState(false)

  const reviewFor = useMemo(() => {
    const map = new Map<string, Review>()
    if (!stage) return map
    for (const review of myReviews ?? []) {
      if (review.stage === stage) map.set(review.application_id, review)
    }
    return map
  }, [myReviews, stage])

  const queue = useMemo(() => {
    if (!stage) return []
    return (apps ?? [])
      .filter((app) =>
        stage === 'final_round'
          ? app.stage === 'group_showcase' || app.stage === 'final_round'
          : app.stage === stage,
      )
      .map((app) => {
        const review = reviewFor.get(app.id) ?? null
        const done = review
          ? review.submitted_at !== null && isComplete(review, categoryIds)
          : false
        return { app, review, done }
      })
  }, [apps, reviewFor, stage, categoryIds])

  const doneCount = queue.filter((q) => q.done).length

  useEffect(() => {
    if (selectedId || queue.length === 0) return
    setSelectedId((queue.find((q) => !q.done) ?? queue[0]).app.id)
  }, [queue, selectedId])

  const isMember = role === 'member'

  useTopBarActions(
    () => (
      <>
        {(stage === 'coffee_chat' || stage === 'group_showcase') && (
          <Link
            to="/groups"
            className="flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition shadow-sm"
          >
            <UsersIcon className="h-4 w-4 text-slate-500" />
            <span>All Groups</span>
          </Link>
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
    [doneCount, queue.length, isMember, stage],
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
            <Button>Go to Applicants List <ArrowRightIcon /></Button>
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
            <Button>Go to Application Compare <ArrowRightIcon /></Button>
          </Link>
        </div>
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
                ? stage === 'coffee_chat' || stage === 'group_showcase'
                  ? 'Choose a group from the Groups screen to load its applicants here, or view all applicants.'
                  : 'No candidates are sitting in this stage right now. Advance candidates from the previous round on the Applicants screen.'
                : stage === 'coffee_chat' || stage === 'group_showcase'
                  ? 'Choose a group from the Groups screen to load its applicants here.'
                  : 'Candidates will appear here once an admin assigns them to your interview queue.'
          }
        />
        {(stage === 'coffee_chat' || stage === 'group_showcase') && (
          <div className="mt-4 flex justify-center">
            <Link to="/groups">
              <Button>Choose a group <ArrowRightIcon /></Button>
            </Link>
          </div>
        )}
      </Card>
    )
  }

  const selected = queue.find((q) => q.app.id === selectedId) ?? queue[0]
  const selectedIndex = queue.findIndex((q) => q.app.id === selected.app.id)

  const grouped = stage === 'coffee_chat' || stage === 'group_showcase'
  const groupStart = grouped ? Math.floor(selectedIndex / GROUP_SIZE) * GROUP_SIZE : 0
  const groupEnd = grouped ? Math.min(groupStart + GROUP_SIZE, queue.length) : queue.length
  const groupNumber = Math.floor(selectedIndex / GROUP_SIZE) + 1
  const groupCount = Math.ceil(queue.length / GROUP_SIZE)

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
      {doneCount === queue.length && queue.length > 0 && (stage === 'coffee_chat' || stage === 'group_showcase') && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-5 py-3 text-xs text-emerald-800 shadow-sm">
          <div className="flex items-center gap-2">
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-600 text-white font-bold text-[10px]">
              ✓
            </span>
            <span className="font-semibold text-emerald-950">
              All {queue.length} applicants in this group have been evaluated!
            </span>
          </div>
          <Link
            to="/groups"
            className="inline-flex items-center gap-1 font-semibold text-emerald-900 hover:text-emerald-950 underline underline-offset-2"
          >
            Choose another group <ArrowRightIcon className="h-3 w-3" />
          </Link>
        </div>
      )}
      {cycle && cycle.current_phase !== 'grading' && (
        <div className="mb-4 flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-5 py-3 text-sm font-medium text-amber-900 shadow-sm">
          <span>⚠️ Grading is currently locked for this round (Phase: {cycle.current_phase}).</span>
        </div>
      )}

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
        groupNumber={groupNumber}
        groupCount={groupCount}
        onSaved={() => {
          refetchReviews()
          refetchApps()
        }}
        onNext={() => goNext(selected.app.id)}
        disabled={cycle?.current_phase !== 'grading'}
      />

      {queueOpen && (
        <QueuePanel
          queue={queue}
          stage={stage}
          grouped={grouped}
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

