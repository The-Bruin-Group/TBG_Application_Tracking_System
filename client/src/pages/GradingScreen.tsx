import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { listGradingQueue, listReviewsForReviewer, saveReview } from '../api/reviews'
import { getRoundCategories, getRubricBands, type RoundCategory, type RubricBand as ScoringRubricBand } from '../api/scoring'
import { useAuthedSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import type { Application, Review, RubricBand, Stage } from '../types'
import { STAGE_LABELS, isComplete, overallScore } from '../types'
import { resolveDocumentUrl } from '../lib/documents'
import PdfViewer from '../components/PdfViewer'
import { useAsync } from '../components/useAsync'
import { useTopBarActions } from '../components/topbar'
import { Avatar, Button, Card, EmptyState, Spinner, formatDate } from '../components/ui'
import { ArrowRightIcon, ExternalLinkIcon, UsersIcon } from '../components/icons'
import { analytics } from '../lib/analytics'

export interface GradeCategory {
  id: string
  label: string
}

export interface NoteField {
  id: string
  label: string
  placeholder: string
}

// Default note fields per stage
const DEFAULT_NOTE_FIELDS: Record<Stage, NoteField[]> = {
  application: [{ id: 'notes', label: 'Reviewer notes', placeholder: 'Optional notes on this application...' }],
  coffee_chat: [
    { id: 'fit', label: 'Cultural & TBG fit notes', placeholder: 'Thoughts on culture, curiosity, and engagement...' },
    { id: 'general', label: 'General observations', placeholder: 'Key strengths, concerns, or follow-ups...' },
  ],
  group_showcase: [
    { id: 'collaboration', label: 'Teamwork & dynamics', placeholder: 'How did they interact with peers in the group activity?...' },
    { id: 'problem_solving', label: 'Case & problem-solving notes', placeholder: 'Quality of ideas and execution...' },
  ],
  final_round: [
    { id: 'case_notes', label: 'Case analysis & structure notes', placeholder: 'Problem breakdown, math/quant, and business insights...' },
    { id: 'behavioral', label: 'Behavioral & leadership notes', placeholder: 'Leadership stories, communication, and executive presence...' },
  ],
  decision: [],
}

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
      { score: 5, title: 'Exceptional', detail: 'Exceeds all expectations with outstanding depth.' },
      { score: 4, title: 'Strong', detail: 'Solid execution, clear communication, above bar.' },
      { score: 3, title: 'On the fence', detail: 'Meets minimum criteria but lacks distinct standout qualities.' },
      { score: 2, title: 'Below bar', detail: 'Significant gaps in key competencies or preparation.' },
      { score: 1, title: 'No', detail: 'Not ready for client engagements.' },
    ]
  }, [rawRubricBands])

  const categoryIds = useMemo(() => categories.map((c) => c.id), [categories])
  const noteFields = stage ? DEFAULT_NOTE_FIELDS[stage] ?? [] : []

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


function ChevronIcon({ dir }: { dir: 'left' | 'right' }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-4 w-4"
      aria-hidden
    >
      <path d={dir === 'left' ? 'M15 18l-6-6 6-6' : 'M9 18l6-6-6-6'} />
    </svg>
  )
}

function NavArrows({
  onPrev,
  onNext,
  hasPrev,
  hasNext,
}: {
  onPrev: () => void
  onNext: () => void
  hasPrev: boolean
  hasNext: boolean
}) {
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        onClick={onPrev}
        disabled={!hasPrev}
        aria-label="Previous applicant"
        className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/25 text-white transition-colors hover:bg-white/10 disabled:opacity-40 disabled:hover:bg-transparent"
      >
        <ChevronIcon dir="left" />
      </button>
      <button
        type="button"
        onClick={onNext}
        disabled={!hasNext}
        aria-label="Next applicant"
        className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/25 text-white transition-colors hover:bg-white/10 disabled:opacity-40 disabled:hover:bg-transparent"
      >
        <ChevronIcon dir="right" />
      </button>
    </div>
  )
}

function CandidateIdentity({ app, size = 'lg' }: { app: Application; size?: 'lg' | 'sm' }) {
  const lg = size === 'lg'
  const initials = (app.full_name || 'Candidate')
    .split(' ')
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
  const meta = [
    app.major,
    `Class of ${app.grad_year}`,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div className={`flex min-w-0 items-center gap-3 ${lg ? 'flex-1' : ''}`}>
      <span
        className={`flex shrink-0 items-center justify-center rounded-full bg-white/15 font-semibold ${
          lg ? 'h-14 w-14 text-lg' : 'h-10 w-10 text-sm'
        }`}
      >
        {initials}
      </span>
      <div className="min-w-0">
        <h1 className={`font-display font-semibold tracking-tight ${lg ? 'text-2xl' : 'text-xl'}`}>
          {app.full_name}
        </h1>
        <p className="truncate text-sm text-bruin-100">{meta}</p>
      </div>
    </div>
  )
}

function isLiveRound(stage: Stage | null): boolean {
  return stage === 'coffee_chat' || stage === 'group_showcase' || stage === 'final_round'
}

function LiveRoundBanner({
  app,
  stage,
  onOpenQueue,
  onQueuePrev,
  onQueueNext,
  hasPrev,
  hasNext,
  groupNumber,
  groupCount,
  queuePosition,
  queueLength,
}: {
  app: Application
  stage: Stage
  onOpenQueue: () => void
  onQueuePrev: () => void
  onQueueNext: () => void
  hasPrev: boolean
  hasNext: boolean
  groupNumber: number
  groupCount: number
  queuePosition: number
  queueLength: number
}) {
  const isFinal = stage === 'final_round'

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl bg-bruin-800 px-6 py-4 text-white">
      <CandidateIdentity app={app} size="sm" />

      <div className="ml-auto flex items-center gap-2">
        <NavArrows
          onPrev={onQueuePrev}
          onNext={onQueueNext}
          hasPrev={hasPrev}
          hasNext={hasNext}
        />
        {isFinal ? (
          <button
            type="button"
            onClick={onOpenQueue}
            className="flex items-center gap-1.5 rounded-lg border border-white/25 px-3.5 py-1.5 text-sm font-medium text-white transition-colors hover:bg-white/10"
          >
            <span>Candidates</span>
            <span className="rounded bg-white/20 px-1.5 py-0.5 text-xs font-semibold text-bruin-100">
              {queuePosition} / {queueLength}
            </span>
          </button>
        ) : groupCount > 0 ? (
          <button
            type="button"
            onClick={onOpenQueue}
            className="rounded-lg border border-white/25 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-white/10"
          >
            Group {groupNumber}
            <span className="ml-1.5 text-bruin-200">/ {groupCount}</span>
          </button>
        ) : null}
      </div>
    </div>
  )
}

type QueueRow = { app: Application; review: Review | null; done: boolean }

const GROUP_SIZE = 5

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

function QueueRowButton({
  row,
  selectedId,
  onSelect,
}: {
  row: QueueRow
  selectedId: string
  onSelect: (id: string) => void
}) {
  const { app, review, done } = row
  const score = review ? overallScore(review) : null

  return (
    <button
      onClick={() => onSelect(app.id)}
      className={`flex w-full items-center gap-2.5 px-4 py-3 text-left transition-colors ${
        app.id === selectedId ? 'bg-bruin-50/80 font-medium' : 'hover:bg-slate-50'
      }`}
    >
      <span
        className={`h-2 w-2 shrink-0 rounded-full ${done ? 'bg-emerald-500' : 'bg-amber-400'}`}
        title={done ? 'Evaluated' : 'Pending evaluation'}
        aria-hidden
      />
      <Avatar name={app.full_name} size="sm" headshotUrl={app.headshot_url} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-1">
          <span className="truncate text-sm font-medium text-slate-900">{app.full_name}</span>
          {done && score !== null && (
            <span className="shrink-0 tabular text-xs font-semibold text-emerald-700">
              ★ {score.toFixed(1)}
            </span>
          )}
        </span>
        <span className="block truncate text-xs text-slate-500">
          {app.major || STAGE_LABELS[app.stage]}
        </span>
      </span>
    </button>
  )
}

function QueuePanel({
  queue,
  selectedId,
  onSelect,
  onClose,
  stage,
  grouped = false,
}: {
  queue: QueueRow[]
  selectedId: string
  onSelect: (id: string) => void
  onClose: () => void
  stage?: Stage | null
  grouped?: boolean
}) {
  const [query, setQuery] = useState('')
  const groups = grouped ? chunk(queue, GROUP_SIZE) : null
  const doneCount = queue.filter((q) => q.done).length
  const isFinal = stage === 'final_round'

  const filteredQueue = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return queue
    return queue.filter(
      (r) =>
        r.app.full_name.toLowerCase().includes(q) ||
        r.app.major?.toLowerCase().includes(q) ||
        r.app.email?.toLowerCase().includes(q),
    )
  }, [queue, query])

  return (
    <div className="fixed inset-0 z-30 flex justify-end">
      <button
        className="absolute inset-0 bg-slate-900/20"
        onClick={onClose}
        aria-label={grouped ? 'Close groups' : isFinal ? 'Close candidates' : 'Close queue'}
      />
      <div className="relative flex h-full w-full max-w-sm flex-col bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              {grouped ? 'Groups' : isFinal ? 'Candidates' : 'Your queue'}
            </h2>
            <p className="text-xs text-slate-500">
              {groups && `${groups.length} group${groups.length === 1 ? '' : 's'} · `}
              {doneCount} of {queue.length} evaluated
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-md px-2 py-1 text-sm text-slate-500 hover:bg-slate-100"
          >
            Close
          </button>
        </div>

        {!grouped && (
          <div className="border-b border-slate-100 p-3">
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search candidate..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-bruin-500 focus:bg-white focus:outline-none focus:ring-1 focus:ring-bruin-500"
            />
          </div>
        )}

        {groups ? (
          <div className="flex-1 overflow-y-auto">
            {groups.map((members, i) => {
              const groupDone = members.filter((m) => m.done).length
              const isCurrent = members.some((m) => m.app.id === selectedId)
              const entry = members.find((m) => !m.done) ?? members[0]
              return (
                <div key={i}>
                  <button
                    type="button"
                    onClick={() => onSelect(entry.app.id)}
                    className={`sticky top-0 flex w-full items-center justify-between border-b border-slate-200 px-5 py-2 text-[11px] font-semibold uppercase tracking-wider transition-colors ${
                      isCurrent
                        ? 'bg-bruin-50 text-bruin-700'
                        : 'bg-slate-50 text-slate-500 hover:bg-slate-100'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      Group {i + 1}
                      {isCurrent && (
                        <span className="rounded bg-bruin-600 px-1.5 py-0.5 text-[9px] font-bold text-white">
                          Current
                        </span>
                      )}
                    </span>
                    <span className={isCurrent ? 'text-bruin-400' : 'text-slate-400'}>
                      {groupDone} / {members.length}
                    </span>
                  </button>
                  <ul className="divide-y divide-slate-100">
                    {members.map((row) => (
                      <li key={row.app.id}>
                        <QueueRowButton row={row} selectedId={selectedId} onSelect={onSelect} />
                      </li>
                    ))}
                  </ul>
                </div>
              )
            })}
          </div>
        ) : (
          <ul className="flex-1 divide-y divide-slate-100 overflow-y-auto">
            {filteredQueue.length === 0 ? (
              <li className="p-6 text-center text-xs text-slate-400">
                No candidates match &quot;{query}&quot;
              </li>
            ) : (
              filteredQueue.map((row) => (
                <li key={row.app.id}>
                  <QueueRowButton row={row} selectedId={selectedId} onSelect={onSelect} />
                </li>
              ))
            )}
          </ul>
        )}
      </div>
    </div>
  )
}

function GradingPane({
  app,
  review,
  reviewerId,
  stage,
  categories,
  guidance,
  noteFields,
  onSaved,
  onNext,
  isMember,
  onOpenQueue,
  onQueuePrev,
  onQueueNext,
  hasPrev,
  hasNext,
  queuePosition,
  queueLength,
  groupNumber,
  groupCount,
  disabled,
}: {
  app: Application
  review: Review | null
  reviewerId: string
  stage: Stage
  categories: GradeCategory[]
  guidance: RubricBand[]
  noteFields: NoteField[]
  onSaved: () => void
  onNext: () => void
  isMember: boolean
  onOpenQueue: () => void
  onQueuePrev: () => void
  onQueueNext: () => void
  hasPrev: boolean
  hasNext: boolean
  queuePosition: number
  queueLength: number
  groupNumber: number
  groupCount: number
  disabled?: boolean
}) {
  const [scores, setScores] = useState<Record<string, number | null>>(() => ({
    ...(review?.scores ?? {}),
  }))
  const [noteValues, setNoteValues] = useState<Record<string, string>>(() => ({
    ...(review?.note_fields ?? {}),
  }))

  function setNoteField(id: string, value: string) {
    setNoteValues((prev) => ({ ...prev, [id]: value }))
  }
  const [saving, setSaving] = useState<'draft' | 'submit' | null>(null)
  const [savedAt, setSavedAt] = useState<string | null>(review?.submitted_at ?? null)

  const total = categories.length
  const scoredCount = categories.filter((c) => typeof scores[c.id] === 'number').length
  const allScored = total > 0 && scoredCount === total
  const running =
    scoredCount === 0
      ? null
      : categories
          .map((c) => scores[c.id])
          .filter((n): n is number => typeof n === 'number')
          .reduce((a, b) => a + b, 0) / scoredCount

  function setScore(id: string, n: number) {
    setScores((prev) => ({ ...prev, [id]: n }))
  }

  function resetScores() {
    setScores({})
  }

  async function persist(submit: boolean) {
    setSaving(submit ? 'submit' : 'draft')
    const saved = await saveReview({
      applicationId: app.id,
      reviewerId,
      stage,
      scores,
      noteFields: noteValues,
      submit,
    })
    setSavedAt(saved.submitted_at)
    setSaving(null)
    onSaved()
    if (submit) {
      analytics.submitReview({ stage, score: running ?? undefined })
      onNext()
    }
  }

  const shown =
    stage === 'application'
      ? categories.filter((c) => c.id === 'resume')
      : categories

  const rubric = {
    title: `${STAGE_LABELS[stage]} Rubric`,
    bands: guidance,
  }

  const material =
    stage === 'application' ? (
      <ResumeDocument app={app} isMember={isMember} />
    ) : stage === 'group_showcase' ? null : (
      <InterviewContext app={app} isMember={isMember} />
    )

  const notesCard = (
    <NoteFieldsCard fields={noteFields} values={noteValues} onChange={setNoteField} disabled={disabled} />
  )

  const leftColumn =
    stage === 'final_round' ? (
      <>
        {notesCard}
        {material}
      </>
    ) : (
      <>
        {material}
        {notesCard}
      </>
    )

  return (
    <div className="space-y-5">
      {isLiveRound(stage) ? (
        <LiveRoundBanner
          app={app}
          stage={stage}
          onOpenQueue={onOpenQueue}
          onQueuePrev={onQueuePrev}
          onQueueNext={onQueueNext}
          hasPrev={hasPrev}
          hasNext={hasNext}
          groupNumber={groupNumber}
          groupCount={groupCount}
          queuePosition={queuePosition}
          queueLength={queueLength}
        />
      ) : isMember ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl bg-bruin-800 px-6 py-4 text-white">
          {queueLength > 0 && (
            <div className="flex items-center gap-2">
              <NavArrows
                onPrev={onQueuePrev}
                onNext={onQueueNext}
                hasPrev={hasPrev}
                hasNext={hasNext}
              />
              <button
                type="button"
                onClick={onOpenQueue}
                className="rounded-lg border border-white/25 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-white/10"
              >
                Queue
                <span className="ml-1.5 text-bruin-200">
                  {queuePosition} / {queueLength}
                </span>
              </button>
            </div>
          )}

          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-white/15 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide">
              {STAGE_LABELS[app.stage]}
            </span>
            <span className="rounded-full bg-gold-500 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-bruin-900">
              Applied {formatDate(app.submitted_at)}
            </span>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-4 rounded-xl bg-bruin-800 px-6 py-5 text-white">
          <CandidateIdentity app={app} size="lg" />

          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-white/15 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide">
              {STAGE_LABELS[app.stage]}
            </span>
            <span className="rounded-full bg-gold-500 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-bruin-900">
              Applied {formatDate(app.submitted_at)}
            </span>
          </div>
        </div>
      )}

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="space-y-5">{leftColumn}</div>

        <div className="space-y-4 xl:sticky xl:top-0">
          <RubricCard title={rubric.title} bands={rubric.bands} />

          <Card>
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
              <h3 className="text-sm font-semibold text-slate-900">Scoring</h3>
              {scoredCount > 0 && (
                <button
                  type="button"
                  onClick={resetScores}
                  className="text-xs font-medium text-slate-500 hover:text-rose-600 cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>
            <div className="divide-y divide-slate-100">
              {shown.map((category) => (
                <ScoreRow
                  key={category.id}
                  label={category.label}
                  value={scores[category.id] ?? null}
                  onChange={(n) => setScore(category.id, n)}
                  disabled={disabled}
                />
              ))}
            </div>
          </Card>

          <Card className="px-5 py-4">
            <div className="flex items-end justify-between">
              <div className="flex items-baseline gap-1.5">
                <span
                  className={`text-4xl font-semibold ${
                    running === null ? 'text-slate-300' : 'text-slate-900'
                  }`}
                >
                  {running === null ? '0.0' : running.toFixed(1)}
                </span>
                <span className="text-lg text-slate-400">/ 5</span>
              </div>
              <span className="text-xs text-slate-500">
                Categories scored{' '}
                <span className="font-semibold text-slate-900">{scoredCount}</span> / {total}
              </span>
            </div>
            <div className="mt-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Aggregate score
            </div>
            <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                className="h-full rounded-full bg-bruin-600 transition-all"
                style={{ width: `${total > 0 ? (scoredCount / total) * 100 : 0}%` }}
              />
            </div>
          </Card>

          <Card className="px-5 py-4">
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => persist(true)}
                disabled={!allScored || saving !== null}
                className="rounded-lg bg-bruin-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-bruin-700 disabled:cursor-not-allowed disabled:bg-slate-300"
              >
                {saving === 'submit' ? 'Submitting…' : 'Submit & next'}
              </button>
              <button
                onClick={() => persist(false)}
                disabled={saving !== null}
                className="rounded-lg border border-slate-300 px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {saving === 'draft' ? 'Saving…' : 'Save draft'}
              </button>
            </div>

            <p className="mt-2 text-xs text-slate-500">
              {!allScored
                ? `Score all ${total} categories to submit.`
                : savedAt
                  ? `Submitted ${formatDate(savedAt)}`
                  : 'Ready to submit.'}
            </p>
          </Card>
        </div>
      </div>
    </div>
  )
}

function ScoreRow({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string
  value: number | null
  onChange: (n: number) => void
  disabled?: boolean
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-5 py-3">
      <span className="text-sm font-medium text-slate-700">{label}</span>
      <span className="flex items-center gap-1" role="group" aria-label={label}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => !disabled && onChange(n)}
            aria-label={`${label}: ${n} of 5`}
            aria-pressed={value === n}
            disabled={disabled}
            className={`h-9 w-9 rounded-lg border text-sm font-semibold transition-all ${
              disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
            } ${
              value !== null && n <= value
                ? 'border-bruin-800 bg-bruin-800 text-white shadow-xs'
                : 'border-slate-300 text-slate-500 hover:border-slate-400 hover:bg-slate-50'
            }`}
          >
            {n}
          </button>
        ))}
      </span>
    </div>
  )
}

function RubricCard({ title, bands }: { title: string; bands: RubricBand[] }) {
  return (
    <Card>
      <div className="border-b border-slate-200 px-5 py-3">
        <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
      </div>
      <ul className="divide-y divide-slate-100">
        {bands.map((band) => (
          <li key={band.score} className="flex gap-3 px-5 py-2.5">
            <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-slate-100 text-xs font-bold text-slate-600">
              {band.score}
            </span>
            <span className="min-w-0">
              <span className="block text-xs font-semibold text-slate-800">
                {band.title}
              </span>
              <span className="block text-xs leading-relaxed text-slate-500">
                {band.detail}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </Card>
  )
}

function PdfFrame({ previewUrl, className = '' }: { previewUrl: string; className?: string }) {
  return (
    <PdfViewer
      url={previewUrl}
      title="Candidate Resume"
      className={className}
      minHeight="min-h-[30rem]"
      maxHeight="max-h-[80vh]"
    />
  )
}

function PdfPreview({ previewUrl, label }: { previewUrl: string; label: string }) {
  const [open, setOpen] = useState(false)
  const resolvedUrl = resolveDocumentUrl(previewUrl)
  const isGoogleDrive = resolvedUrl?.includes('drive.google.com')

  if (!resolvedUrl) {
    return null
  }

  if (isGoogleDrive) {
    return (
      <a
        href={resolvedUrl}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1.5 rounded-lg bg-bruin-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-bruin-700"
      >
        Open Resume (Drive)
        <ExternalLinkIcon />
      </a>
    )
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-lg bg-bruin-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-bruin-700"
      >
        Preview Resume
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 p-4">
          <div className="relative w-full max-w-6xl overflow-hidden rounded-3xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Resume Preview</h3>
                <p className="text-xs text-slate-500">{label}</p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-md px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100"
              >
                Close
              </button>
            </div>
            <PdfFrame previewUrl={previewUrl} className="h-[80vh]" />
          </div>
        </div>
      )}
    </>
  )
}

function ResumeDocument({ app, isMember }: { app: Application; isMember: boolean }) {
  const previewUrl = isMember ? app.name_blocked_resume_url ?? app.resume_url : app.resume_url

  if (isMember) {
    return (
      <Card className="overflow-hidden">
        <PdfFrame previewUrl={previewUrl} className="h-[80vh]" />
      </Card>
    )
  }

  return (
    <Card className="min-h-128">
      <div className="flex items-center justify-between border-b border-slate-200 px-6 py-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">Resume</h3>
          <p className="text-xs text-slate-500">Applicant resume document.</p>
        </div>
        <PdfPreview previewUrl={previewUrl} label="Applicant resume" />
      </div>

      <div className="space-y-6 px-8 py-7">
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 text-sm text-slate-700">
          Click &quot;Preview Resume&quot; above to view the applicant&apos;s full resume.
        </div>
      </div>
    </Card>
  )
}


function InterviewContext({ app, isMember }: { app: Application; isMember: boolean }) {
  const previewUrl = isMember ? app.name_blocked_resume_url ?? app.resume_url : app.resume_url
  const [showResponses, setShowResponses] = useState(false)

  return (
    <Card>
      <div className="flex items-center justify-between border-b border-slate-200 px-6 py-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            Candidate Background · Reference
          </h3>
          <p className="text-xs text-slate-500">Open resume and written responses during evaluation.</p>
        </div>
        <PdfPreview
          previewUrl={previewUrl}
          label={isMember ? 'Name-blocked resume' : 'Applicant resume'}
        />
      </div>

      <div className="space-y-4 px-6 py-5">
        <div>
          <button
            type="button"
            onClick={() => setShowResponses((open) => !open)}
            aria-expanded={showResponses}
            className="flex w-full items-center justify-between rounded-lg border border-slate-300 px-4 py-2.5 text-left text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <span>
              Written application answers
              <span className="ml-1.5 text-slate-400">({app.responses.length})</span>
            </span>
            <span className={`transition-transform ${showResponses ? 'rotate-90' : ''}`}>
              <ChevronIcon dir="right" />
            </span>
          </button>

          {showResponses && (
            <ul className="mt-4 space-y-3">
              {app.responses.map((response) => (
                <li key={response.prompt_id} className="rounded-lg bg-slate-50 p-3">
                  <p className="text-xs font-semibold text-slate-700">{response.prompt}</p>
                  <p className="mt-1 text-sm leading-relaxed text-slate-600 whitespace-pre-wrap">
                    {response.answer}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Card>
  )
}

function NoteFieldsCard({
  fields,
  values,
  onChange,
  disabled,
}: {
  fields: NoteField[]
  values: Record<string, string>
  onChange: (id: string, value: string) => void
  disabled?: boolean
}) {
  if (fields.length === 0) return null
  const single = fields.length === 1

  return (
    <Card className="space-y-4 px-5 py-4">
      {!single && <h3 className="text-sm font-semibold text-slate-900">Interview Notes</h3>}
      {fields.map((field) => (
        <div key={field.id}>
          <label
            htmlFor={`note-${field.id}`}
            className="text-sm font-semibold text-slate-900"
          >
            {field.label}
          </label>
          <textarea
            id={`note-${field.id}`}
            value={values[field.id] ?? ''}
            onChange={(e) => onChange(field.id, e.target.value)}
            disabled={disabled}
            rows={single ? 4 : 3}
            placeholder={field.placeholder}
            className={`mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none placeholder:text-slate-400 focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500 ${
              disabled ? 'cursor-not-allowed bg-slate-50 text-slate-500' : ''
            }`}
          />
        </div>
      ))}
    </Card>
  )
}
