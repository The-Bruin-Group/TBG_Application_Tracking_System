import { useEffect, useMemo, useState } from 'react'
import { getCycle, listGradingQueue, listReviewsByReviewer, saveReview } from '../mock/api'
import {
  ROUND_CONFIG,
  RESPONSE_RUBRIC,
  RESUME_RUBRIC,
  categoryIdsFor,
  type GradeCategory,
  type NoteField,
} from '../mock/data'
import { useAuthedSession } from '../context/SessionContext'
import type { Application, Cycle, Review, RubricBand, Stage } from '../types'
import { GPA_TYPE_LABELS, STAGE_LABELS, STANDING_LABELS, isComplete, overallScore } from '../types'
import { useAsync } from '../components/useAsync'
import { useTopBarActions } from '../components/topbar'
import { Avatar, Card, EmptyState, Spinner, formatDate } from '../components/ui'

type View = 'resume' | 'responses'

/**
 * The grading surface, used by both members and admins.
 *
 * What it grades follows the *cycle's* current round — a resume screen shows the
 * resume and written responses; a coffee chat or interview round shows the
 * candidate for reference and scores live categories. The queue is scoped to
 * that round too, so nobody grades last round's stage by accident.
 *
 * Demographics are never fetched here: `listGradingQueue` strips them so they
 * cannot influence a score.
 */
export default function GradingScreen() {
  const { user, role } = useAuthedSession()

  const { data: cycle } = useAsync<Cycle>(getCycle, [])
  const { data: apps, loading } = useAsync<Application[]>(
    () => listGradingQueue(user.id, role),
    [user.id, role],
  )
  const {
    data: myReviews,
    loading: reviewsLoading,
    refetch,
  } = useAsync<Review[]>(() => listReviewsByReviewer(user.id), [user.id])

  const stage = cycle?.current_stage ?? null
  const config = stage ? ROUND_CONFIG[stage] : null
  const categoryIds = useMemo(() => (stage ? categoryIdsFor(stage) : []), [stage])

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [view, setView] = useState<View>('resume')
  const [queueOpen, setQueueOpen] = useState(false)

  /** Review for this reviewer at the *current round* — the one being graded now. */
  const reviewFor = useMemo(() => {
    const map = new Map<string, Review>()
    if (!stage) return map
    for (const review of myReviews ?? []) {
      if (review.stage === stage) map.set(review.application_id, review)
    }
    return map
  }, [myReviews, stage])

  /** Only applicants live in the round the club is actually running. */
  const queue = useMemo(() => {
    if (!stage) return []
    return (apps ?? [])
      .filter((app) => app.stage === stage)
      .map((app) => {
        const review = reviewFor.get(app.id) ?? null
        const done = review
          ? review.submitted_at !== null && isComplete(review, categoryIds)
          : false
        return { app, review, done }
      })
  }, [apps, reviewFor, stage, categoryIds])

  const doneCount = queue.filter((q) => q.done).length

  // Land on the first ungraded applicant rather than an empty pane.
  useEffect(() => {
    if (selectedId || queue.length === 0) return
    setSelectedId((queue.find((q) => !q.done) ?? queue[0]).app.id)
  }, [queue, selectedId])

  const gradeable = config?.surface !== 'none'
  const isMember = role === 'member'

  // Members drive Resume/Free-response, Queue and prev/next from the banner
  // (see GradingPane), so the top bar only carries their progress counter.
  useTopBarActions(
    () => (
      <>
        {config?.surface === 'application' && !isMember && (
          <ViewToggle value={view} onChange={setView} />
        )}
        {gradeable && queue.length > 0 && (
          <>
            {/* Live rounds carry the Queue inside the banner for both roles,
                so the admin top-bar button would be a duplicate there. */}
            {!isMember && !isLiveRound(stage) && (
              <button
                onClick={() => setQueueOpen(true)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Queue
                <span className="ml-1.5 text-slate-400">{queue.length}</span>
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
    [view, doneCount, queue.length, config?.surface, gradeable, isMember, stage],
  )

  if (loading || reviewsLoading || !cycle || !config || !stage) {
    return (
      <Card>
        <Spinner label="Loading your queue" />
      </Card>
    )
  }

  // Deliberation round — nothing to grade.
  if (config.surface === 'none') {
    return (
      <Card>
        <EmptyState
          title={`${STAGE_LABELS[stage]} is deliberation, not grading`}
          hint="Scoring is done. Decisions happen on the Applicants screen."
        />
      </Card>
    )
  }

  if (queue.length === 0) {
    return (
      <Card>
        <EmptyState
          title={`Nothing to grade in ${STAGE_LABELS[stage]} yet`}
          hint={
            role === 'admin'
              ? 'No applicants are sitting in this round right now.'
              : 'Applicants show up here once an admin assigns them to you for this round.'
          }
        />
      </Card>
    )
  }

  const selected = queue.find((q) => q.app.id === selectedId) ?? queue[0]
  const selectedIndex = queue.findIndex((q) => q.app.id === selected.app.id)

  // On the live rounds the banner arrows stay inside the current group — the
  // Groups button/panel is the only way to cross into another group. Other
  // rounds have no groups, so the arrows range over the whole queue.
  const grouped = isLiveRound(stage)
  const groupStart = grouped ? Math.floor(selectedIndex / GROUP_SIZE) * GROUP_SIZE : 0
  const groupEnd = grouped ? Math.min(groupStart + GROUP_SIZE, queue.length) : queue.length
  const groupNumber = Math.floor(selectedIndex / GROUP_SIZE) + 1
  const groupCount = Math.ceil(queue.length / GROUP_SIZE)

  /** After a submit, jump to the next person who still needs a score. */
  function goNext(fromId: string) {
    const index = queue.findIndex((q) => q.app.id === fromId)
    const after = queue.slice(index + 1).find((q) => !q.done)
    const anywhere = queue.find((q) => !q.done && q.app.id !== fromId)
    const next = after ?? anywhere
    if (next) {
      setSelectedId(next.app.id)
      setView('resume')
    }
  }

  /** Plain positional movement through the queue — the banner arrows. */
  function step(delta: number) {
    const target = queue[selectedIndex + delta]
    if (target) setSelectedId(target.app.id)
  }

  return (
    <>
      <GradingPane
        key={selected.app.id}
        app={selected.app}
        review={selected.review}
        reviewerId={user.id}
        stage={stage}
        surface={config.surface}
        categories={config.categories}
        guidance={config.guidance}
        noteFields={config.noteFields}
        view={view}
        isMember={isMember}
        onViewChange={setView}
        onOpenQueue={() => setQueueOpen(true)}
        onQueuePrev={() => step(-1)}
        onQueueNext={() => step(1)}
        hasPrev={selectedIndex > groupStart}
        hasNext={selectedIndex < groupEnd - 1}
        queuePosition={selectedIndex + 1}
        queueLength={queue.length}
        groupNumber={groupNumber}
        groupCount={groupCount}
        onSaved={refetch}
        onNext={() => goNext(selected.app.id)}
      />

      {queueOpen && (
        <QueuePanel
          queue={queue}
          grouped={isLiveRound(stage)}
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

function ViewToggle({
  value,
  onChange,
  tone = 'light',
}: {
  value: View
  onChange: (v: View) => void
  tone?: 'light' | 'dark'
}) {
  const options: { value: View; label: string }[] = [
    { value: 'resume', label: 'Resume' },
    { value: 'responses', label: 'Free response' },
  ]
  const dark = tone === 'dark'

  return (
    <div
      className={`flex rounded-lg border p-0.5 ${dark ? 'border-white/25' : 'border-slate-300'}`}
      role="group"
    >
      {options.map((option) => (
        <button
          key={option.value}
          onClick={() => onChange(option.value)}
          aria-pressed={value === option.value}
          className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
            value === option.value
              ? dark
                ? 'bg-white text-bruin-800'
                : 'bg-bruin-700 text-white'
              : dark
                ? 'text-bruin-100 hover:text-white'
                : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

/** Chevron for the banner prev/next arrows. */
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

/** Prev/next stepper through the grading queue, for the dark banner. */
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

/** Candidate name + headline stats on the grading banner. */
function CandidateIdentity({ app, size = 'lg' }: { app: Application; size?: 'lg' | 'sm' }) {
  const lg = size === 'lg'
  const initials = app.full_name
    .split(' ')
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
  // The compact (coffee-chat) banner drops the "(X - Y Years Attended)" note
  // from the standing so the line stays short; the full banner keeps it.
  const standing = app.standing
    ? lg
      ? STANDING_LABELS[app.standing]
      : STANDING_LABELS[app.standing].replace(/\s*\([^)]*\)/, '')
    : null
  const meta = [
    app.major,
    'UCLA',
    standing,
    `Expected ${app.grad_year}`,
    `${app.gpa_type ? GPA_TYPE_LABELS[app.gpa_type] : 'GPA'} ${app.gpa.toFixed(2)}`,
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
        <h1 className={`font-semibold tracking-tight ${lg ? 'text-2xl' : 'text-xl'}`}>
          {app.full_name}
        </h1>
        <p className="truncate text-sm text-bruin-100">{meta}</p>
      </div>
    </div>
  )
}

/**
 * Rounds that use the shared in-person banner below — candidate identity plus
 * inline arrows/queue, read identically for admins and members. The final round
 * is excluded: it keeps the candidate-background reference layout.
 */
function isLiveRound(stage: Stage | null): boolean {
  return stage === 'coffee_chat' || stage === 'group_showcase'
}

/**
 * Banner for the in-person live rounds (coffee chat, group showcase). Reads the
 * same for admins and members: candidate identity, prev/next arrows and the
 * queue all live here, identically for both roles.
 */
function LiveRoundBanner({
  app,
  onOpenQueue,
  onQueuePrev,
  onQueueNext,
  hasPrev,
  hasNext,
  groupNumber,
  groupCount,
}: {
  app: Application
  onOpenQueue: () => void
  onQueuePrev: () => void
  onQueueNext: () => void
  hasPrev: boolean
  hasNext: boolean
  groupNumber: number
  groupCount: number
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl bg-bruin-800 px-6 py-4 text-white">
      <CandidateIdentity app={app} size="sm" />

      {groupCount > 0 && (
        <div className="ml-auto flex items-center gap-2">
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
            Group {groupNumber}
            <span className="ml-1.5 text-bruin-200">/ {groupCount}</span>
          </button>
        </div>
      )}
    </div>
  )
}

type QueueRow = { app: Application; review: Review | null; done: boolean }

/** Applicants per group on the live-round Groups panel. UI-only for now — real
 *  membership will come from the backend; here we just chunk the queue. */
const GROUP_SIZE = 4

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/** One selectable person row, shared by the flat queue and the grouped view. */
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
  return (
    <button
      onClick={() => onSelect(app.id)}
      className={`flex w-full items-center gap-2.5 px-4 py-3 text-left transition-colors ${
        app.id === selectedId ? 'bg-bruin-50' : 'hover:bg-slate-50'
      }`}
    >
      <span
        className={`h-1.5 w-1.5 shrink-0 rounded-full ${done ? 'bg-emerald-500' : 'bg-amber-400'}`}
        aria-hidden
      />
      <Avatar name={app.full_name} size="sm" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-slate-900">{app.full_name}</span>
        <span className="block truncate text-xs text-slate-500">
          {STAGE_LABELS[app.stage]}
          {done && review && ` · ${overallScore(review)?.toFixed(1)}`}
        </span>
      </span>
    </button>
  )
}

/**
 * Slide-over of the reviewer's people to grade. On the live rounds it reads as
 * Groups — the queue chunked into groups of `GROUP_SIZE` — otherwise it's the
 * flat queue.
 */
function QueuePanel({
  queue,
  selectedId,
  onSelect,
  onClose,
  grouped = false,
}: {
  queue: QueueRow[]
  selectedId: string
  onSelect: (id: string) => void
  onClose: () => void
  grouped?: boolean
}) {
  const groups = grouped ? chunk(queue, GROUP_SIZE) : null
  const doneCount = queue.filter((q) => q.done).length

  return (
    <div className="fixed inset-0 z-30 flex justify-end">
      <button
        className="absolute inset-0 bg-slate-900/20"
        onClick={onClose}
        aria-label={grouped ? 'Close groups' : 'Close queue'}
      />
      <div className="relative flex h-full w-full max-w-sm flex-col bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              {grouped ? 'Groups' : 'Your queue'}
            </h2>
            <p className="text-xs text-slate-500">
              {groups && `${groups.length} group${groups.length === 1 ? '' : 's'} · `}
              {doneCount} of {queue.length} submitted
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-md px-2 py-1 text-sm text-slate-500 hover:bg-slate-100"
          >
            Close
          </button>
        </div>

        {groups ? (
          <div className="flex-1 overflow-y-auto">
            {groups.map((members, i) => {
              const groupDone = members.filter((m) => m.done).length
              const isCurrent = members.some((m) => m.app.id === selectedId)
              // Jump into a group where the reviewer left off — first ungraded
              // person, or the first if the whole group is done.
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
            {queue.map((row) => (
              <li key={row.app.id}>
                <QueueRowButton row={row} selectedId={selectedId} onSelect={onSelect} />
              </li>
            ))}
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
  surface,
  categories,
  guidance,
  noteFields,
  view,
  onSaved,
  onNext,
  isMember,
  onViewChange,
  onOpenQueue,
  onQueuePrev,
  onQueueNext,
  hasPrev,
  hasNext,
  queuePosition,
  queueLength,
  groupNumber,
  groupCount,
}: {
  app: Application
  review: Review | null
  reviewerId: string
  stage: Stage
  surface: 'application' | 'interview' | 'notes'
  categories: GradeCategory[]
  guidance: RubricBand[]
  noteFields: NoteField[]
  view: View
  onSaved: () => void
  onNext: () => void
  isMember: boolean
  onViewChange: (v: View) => void
  onOpenQueue: () => void
  onQueuePrev: () => void
  onQueueNext: () => void
  hasPrev: boolean
  hasNext: boolean
  queuePosition: number
  queueLength: number
  groupNumber: number
  groupCount: number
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
  const allScored = scoredCount === total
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
      application_id: app.id,
      reviewer_id: reviewerId,
      stage,
      scores,
      note_fields: noteValues,
      submit,
    })
    setSavedAt(saved.submitted_at)
    setSaving(null)
    onSaved()
    if (submit) onNext()
  }

  // Which categories the score card shows right now. On the application surface
  // this follows the resume / free-response tab; interviews show all at once.
  const shown =
    surface === 'application'
      ? view === 'resume'
        ? categories.filter((c) => c.id === 'resume')
        : categories.filter((c) => c.id !== 'resume')
      : categories

  const rubric =
    surface === 'application'
      ? view === 'resume'
        ? { title: 'Resume rubric', bands: RESUME_RUBRIC }
        : { title: 'Written response rubric', bands: RESPONSE_RUBRIC }
      : { title: `${STAGE_LABELS[stage]} rubric`, bands: guidance }

  // The material being graded on the left.
  const material =
    surface === 'application' ? (
      view === 'resume' ? (
        <ResumeDocument app={app} isMember={isMember} />
      ) : (
        <ResponsesDocument app={app} />
      )
    ) : surface === 'notes' ? (
      // Group Showcase grades purely on the note boxes below — no reference
      // header. Other note rounds (the coffee chat) keep theirs.
      stage === 'group_showcase' ? null : <NotesReference app={app} stage={stage} />
    ) : (
      <InterviewContext app={app} isMember={isMember} />
    )

  const notesCard = (
    <NoteFieldsCard fields={noteFields} values={noteValues} onChange={setNoteField} />
  )

  // The final round is a live case interview: the reviewer's own notes lead and
  // the candidate's application sits beneath as reference. Every other round
  // puts the graded material first.
  const leftColumn =
    surface === 'interview' ? (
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
      {/* Candidate banner. The in-person live rounds use one shared bar for both
          roles (identity is shown either way). Other rounds keep grading blind
          for members — the banner doubles as their control bar, carrying the
          view toggle, queue and arrows in place of the withheld identity. */}
      {isLiveRound(stage) ? (
        <LiveRoundBanner
          app={app}
          onOpenQueue={onOpenQueue}
          onQueuePrev={onQueuePrev}
          onQueueNext={onQueueNext}
          hasPrev={hasPrev}
          hasNext={hasNext}
          groupNumber={groupNumber}
          groupCount={groupCount}
        />
      ) : isMember ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl bg-bruin-800 px-6 py-4 text-white">
          {surface === 'application' && (
            <ViewToggle value={view} onChange={onViewChange} tone="dark" />
          )}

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
        {/* Left: the material being graded, plus this round's note boxes.
            Order depends on the round — see `leftColumn` above. */}
        <div className="space-y-5">{leftColumn}</div>

        {/* Right: rubric, scores, notes */}
        <div className="space-y-4 xl:sticky xl:top-0">
          <RubricCard title={rubric.title} bands={rubric.bands} />

          <Card>
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
              <h3 className="text-sm font-semibold text-slate-900">Scoring</h3>
              <div className="flex items-center gap-3">
                {scoredCount > 0 && (
                  <button
                    type="button"
                    onClick={resetScores}
                    className="text-xs font-medium text-slate-500 hover:text-rose-600"
                  >
                    Reset
                  </button>
                )}
                <span className="text-xs text-slate-500">Rate 1–5 per category</span>
              </div>
            </div>
            <div className="divide-y divide-slate-100">
              {shown.map((category) => (
                <ScoreRow
                  key={category.id}
                  label={category.label}
                  value={scores[category.id] ?? null}
                  onChange={(n) => setScore(category.id, n)}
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
                style={{ width: `${(scoredCount / total) * 100}%` }}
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
                ? surface === 'application'
                  ? `Score all ${total} categories to submit — switch tabs to reach the rest.`
                  : `Score all ${total} categories to submit.`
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
}: {
  label: string
  value: number | null
  onChange: (n: number) => void
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-5 py-3">
      <span className="text-sm font-medium text-slate-700">{label}</span>
      <span className="flex items-center gap-1" role="group" aria-label={label}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => onChange(n)}
            aria-label={`${label}: ${n} of 5`}
            aria-pressed={value === n}
            className={`h-9 w-9 rounded-lg border text-sm font-medium transition-colors ${
              value !== null && n <= value
                ? 'border-bruin-500 bg-bruin-500 text-white'
                : 'border-slate-300 text-slate-500 hover:border-slate-400'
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

/** Renders a PDF inline, or a fallback message when there is nothing to show. */
function PdfFrame({ previewUrl, className = '' }: { previewUrl: string; className?: string }) {
  const embeddedUrl = previewUrl.startsWith('#/') ? previewUrl.slice(1) : previewUrl
  return (
    <div className={`bg-slate-100 ${className}`}>
      {embeddedUrl && embeddedUrl !== '#' ? (
        <iframe src={embeddedUrl} title="Resume" className="h-full w-full" />
      ) : (
        <div className="flex h-full items-center justify-center px-6 text-center text-sm text-slate-500">
          No resume is available to display for this application.
        </div>
      )}
    </div>
  )
}

function PdfPreview({ previewUrl, label }: { previewUrl: string; label: string }) {
  const [open, setOpen] = useState(false)

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-lg bg-bruin-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-bruin-700"
      >
        Preview PDF
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 p-4">
          <div className="relative w-full max-w-6xl overflow-hidden rounded-3xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">PDF preview</h3>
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

  // Members grade with the resume rendered inline — no click to preview. The
  // URL is still the name-blocked one; redaction is the backend's job.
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
          <p className="text-xs text-slate-500">Raw resume preview for grading.</p>
        </div>
        <PdfPreview previewUrl={previewUrl} label="Applicant resume" />
      </div>

      <div className="space-y-6 px-8 py-7">
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 text-sm text-slate-700">
          Open the preview to see the applicant resume.
        </div>
      </div>
    </Card>
  )
}

function ResponsesDocument({ app }: { app: Application }) {
  return (
    <Card className="min-h-128">
      <div className="border-b border-slate-200 px-6 py-3">
        <h3 className="text-sm font-semibold text-slate-900">Written responses</h3>
      </div>
      <ul className="divide-y divide-slate-100">
        {app.responses.map((response, i) => (
          <li key={response.prompt_id} className="px-8 py-6">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Response {i + 1}
            </div>
            <p className="mt-1 text-sm font-semibold text-slate-800">{response.prompt}</p>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">{response.answer}</p>
          </li>
        ))}
      </ul>
    </Card>
  )
}

/**
 * Reference material for a live round. There is no interview transcript to show —
 * scoring is of the conversation happening now — so this gives the interviewer
 * the candidate's background to ground it, application and resume together.
 */
function InterviewContext({ app, isMember }: { app: Application; isMember: boolean }) {
  const previewUrl = isMember ? app.name_blocked_resume_url ?? app.resume_url : app.resume_url
  const [showResponses, setShowResponses] = useState(false)

  return (
    <Card>
      <div className="flex items-center justify-between border-b border-slate-200 px-6 py-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            Candidate background · for reference
          </h3>
          <p className="text-xs text-slate-500">Open the name-blocked resume preview while you grade.</p>
        </div>
        <PdfPreview
          previewUrl={previewUrl}
          label={isMember ? 'Name-blocked resume' : 'Applicant resume'}
        />
      </div>

      <div className="space-y-4 px-6 py-5">
        {/* Kept collapsed by default so the notes above stay in view; the written
            answers are reference only, opened on demand like the resume. */}
        <div>
          <button
            type="button"
            onClick={() => setShowResponses((open) => !open)}
            aria-expanded={showResponses}
            className="flex w-full items-center justify-between rounded-lg border border-slate-300 px-4 py-2.5 text-left text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <span>
              From their application
              <span className="ml-1.5 text-slate-400">{app.responses.length}</span>
            </span>
            <span className={`transition-transform ${showResponses ? 'rotate-90' : ''}`}>
              <ChevronIcon dir="right" />
            </span>
          </button>

          {showResponses && (
            <ul className="mt-4 space-y-3">
              {app.responses.map((response) => (
                <li key={response.prompt_id}>
                  <p className="text-xs font-medium text-slate-500">{response.prompt}</p>
                  <p className="mt-0.5 text-sm leading-relaxed text-slate-600">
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

/**
 * Left pane for a note-taking round (the coffee chat). There is no document to
 * grade — the conversation is the material — so this is just a header with the
 * candidate's raw, non-blocked resume on hand for reference. The note boxes
 * themselves render below in `NoteFieldsCard`.
 */
function NotesReference({ app, stage }: { app: Application; stage: Stage }) {
  return (
    <Card className="px-6 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            {STAGE_LABELS[stage]}
          </h3>
          <p className="text-xs text-slate-500">
            Record your thoughts below
          </p>
        </div>
        <PdfPreview previewUrl={app.resume_url} label="Applicant resume" />
      </div>
    </Card>
  )
}

/** The round's free-text note boxes. One field on most rounds, several on a chat. */
function NoteFieldsCard({
  fields,
  values,
  onChange,
}: {
  fields: NoteField[]
  values: Record<string, string>
  onChange: (id: string, value: string) => void
}) {
  if (fields.length === 0) return null
  const single = fields.length === 1

  return (
    <Card className="space-y-4 px-5 py-4">
      {!single && <h3 className="text-sm font-semibold text-slate-900">Notes</h3>}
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
            rows={single ? 4 : 3}
            placeholder={field.placeholder}
            className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none placeholder:text-slate-400 focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500"
          />
        </div>
      ))}
    </Card>
  )
}
