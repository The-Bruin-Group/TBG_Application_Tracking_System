import { useEffect, useMemo, useState } from 'react'
import { getCycle, listGradingQueue, listReviewsByReviewer, saveReview } from '../mock/api'
import {
  ROUND_CONFIG,
  RESPONSE_RUBRIC,
  RESUME_RUBRIC,
  categoryIdsFor,
  type GradeCategory,
} from '../mock/data'
import { useSession } from '../context/SessionContext'
import type { Application, Cycle, Review, RubricBand, Stage } from '../types'
import { STAGE_LABELS, isComplete, overallScore } from '../types'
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
  const { user, role } = useSession()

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

  useTopBarActions(
    () => (
      <>
        {config?.surface === 'application' && (
          <ViewToggle value={view} onChange={setView} />
        )}
        {gradeable && queue.length > 0 && (
          <>
            <button
              onClick={() => setQueueOpen(true)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Queue
              <span className="ml-1.5 text-slate-400">{queue.length}</span>
            </button>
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
    [view, doneCount, queue.length, config?.surface, gradeable],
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
        view={view}
        onSaved={refetch}
        onNext={() => goNext(selected.app.id)}
      />

      {queueOpen && (
        <QueuePanel
          queue={queue}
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

function ViewToggle({ value, onChange }: { value: View; onChange: (v: View) => void }) {
  const options: { value: View; label: string }[] = [
    { value: 'resume', label: 'Resume' },
    { value: 'responses', label: 'Free response' },
  ]

  return (
    <div className="flex rounded-lg border border-slate-300 p-0.5" role="group">
      {options.map((option) => (
        <button
          key={option.value}
          onClick={() => onChange(option.value)}
          aria-pressed={value === option.value}
          className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
            value === option.value
              ? 'bg-bruin-700 text-white'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

type QueueRow = { app: Application; review: Review | null; done: boolean }

function QueuePanel({
  queue,
  selectedId,
  onSelect,
  onClose,
}: {
  queue: QueueRow[]
  selectedId: string
  onSelect: (id: string) => void
  onClose: () => void
}) {
  return (
    <div className="fixed inset-0 z-30 flex justify-end">
      <button
        className="absolute inset-0 bg-slate-900/20"
        onClick={onClose}
        aria-label="Close queue"
      />
      <div className="relative flex h-full w-full max-w-sm flex-col bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Your queue</h2>
            <p className="text-xs text-slate-500">
              {queue.filter((q) => q.done).length} of {queue.length} submitted
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-md px-2 py-1 text-sm text-slate-500 hover:bg-slate-100"
          >
            Close
          </button>
        </div>

        <ul className="flex-1 divide-y divide-slate-100 overflow-y-auto">
          {queue.map(({ app, review, done }) => (
            <li key={app.id}>
              <button
                onClick={() => onSelect(app.id)}
                className={`flex w-full items-center gap-2.5 px-4 py-3 text-left transition-colors ${
                  app.id === selectedId ? 'bg-bruin-50' : 'hover:bg-slate-50'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    done ? 'bg-emerald-500' : 'bg-amber-400'
                  }`}
                  aria-hidden
                />
                <Avatar name={app.full_name} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-slate-900">
                    {app.full_name}
                  </span>
                  <span className="block truncate text-xs text-slate-500">
                    {STAGE_LABELS[app.stage]}
                    {done && review && ` · ${overallScore(review)?.toFixed(1)}`}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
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
  view,
  onSaved,
  onNext,
}: {
  app: Application
  review: Review | null
  reviewerId: string
  stage: Stage
  surface: 'application' | 'interview'
  categories: GradeCategory[]
  guidance: RubricBand[]
  view: View
  onSaved: () => void
  onNext: () => void
}) {
  const [scores, setScores] = useState<Record<string, number | null>>(() => ({
    ...(review?.scores ?? {}),
  }))
  const [notes, setNotes] = useState(review?.notes ?? '')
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
      notes,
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

  return (
    <div className="space-y-5">
      {/* Candidate banner */}
      <div className="flex flex-wrap items-center gap-4 rounded-xl bg-bruin-800 px-6 py-5 text-white">
        <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-white/15 text-lg font-semibold">
          {app.full_name
            .split(' ')
            .map((p) => p[0])
            .slice(0, 2)
            .join('')}
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-semibold tracking-tight">{app.full_name}</h1>
          <p className="text-sm text-bruin-100">
            {app.major} · UCLA · Expected {app.grad_year} · GPA {app.gpa.toFixed(2)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-white/15 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide">
            {STAGE_LABELS[app.stage]}
          </span>
          <span className="rounded-full bg-gold-500 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-bruin-900">
            Applied {formatDate(app.submitted_at)}
          </span>
        </div>
      </div>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_24rem]">
        {/* Left: the material being graded */}
        {surface === 'application' ? (
          view === 'resume' ? (
            <ResumeDocument app={app} />
          ) : (
            <ResponsesDocument app={app} />
          )
        ) : (
          <InterviewContext app={app} stage={stage} />
        )}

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
            <div className="flex items-baseline justify-between">
              <label htmlFor="review-notes" className="text-sm font-semibold text-slate-900">
                Notes
              </label>
              <span className="text-xs text-slate-400">{notes.length} / 500</span>
            </div>
            <textarea
              id="review-notes"
              value={notes}
              maxLength={500}
              onChange={(e) => setNotes(e.target.value)}
              rows={4}
              placeholder="Strengths, flags, notable context — specific enough that someone who wasn't there can follow your reasoning."
              className="mt-2 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none placeholder:text-slate-400 focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500"
            />

            <div className="mt-3 flex flex-wrap items-center gap-2">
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

/**
 * Stands in for the rendered PDF. `resume_url` is a placeholder until uploads
 * exist — when they do, this becomes an embed and the parsed highlights move
 * alongside it rather than replacing it.
 */
function ResumeDocument({ app }: { app: Application }) {
  return (
    <Card className="min-h-[32rem]">
      <div className="flex items-center justify-between border-b border-slate-200 px-6 py-3">
        <h3 className="text-sm font-semibold text-slate-900">Resume</h3>
        <a
          href={app.resume_url}
          className="text-sm font-medium text-bruin-600 hover:underline"
        >
          Open PDF ↗
        </a>
      </div>

      <div className="space-y-6 px-8 py-7">
        <div className="border-b border-slate-200 pb-4">
          <div className="text-xl font-semibold text-slate-900">{app.full_name}</div>
          <div className="mt-0.5 text-sm text-slate-500">
            {app.email} · {app.major} · Class of {app.grad_year}
          </div>
          <p className="mt-2 text-sm text-slate-700">{app.resume_highlights.headline}</p>
        </div>

        <div>
          <div className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Experience
          </div>
          <ul className="space-y-4">
            {app.resume_highlights.experience.map((job) => (
              <li key={`${job.org}-${job.role}`}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-800">
                    {job.role} · {job.org}
                  </span>
                  <span className="text-xs text-slate-400">{job.dates}</span>
                </div>
                <ul className="mt-1 list-disc space-y-1 pl-5">
                  {job.bullets.map((bullet) => (
                    <li key={bullet} className="text-sm leading-relaxed text-slate-600">
                      {bullet}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Skills
          </div>
          <div className="flex flex-wrap gap-1.5">
            {app.resume_highlights.skills.map((skill) => (
              <span
                key={skill}
                className="rounded-md bg-slate-100 px-2 py-0.5 text-xs text-slate-600"
              >
                {skill}
              </span>
            ))}
          </div>
        </div>
      </div>
    </Card>
  )
}

function ResponsesDocument({ app }: { app: Application }) {
  return (
    <Card className="min-h-[32rem]">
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
function InterviewContext({ app, stage }: { app: Application; stage: Stage }) {
  return (
    <Card className="min-h-[32rem]">
      <div className="flex items-center justify-between border-b border-slate-200 px-6 py-3">
        <h3 className="text-sm font-semibold text-slate-900">
          Candidate background · for reference
        </h3>
        <a
          href={app.resume_url}
          className="text-sm font-medium text-bruin-600 hover:underline"
        >
          Open resume ↗
        </a>
      </div>

      <div className="space-y-6 px-8 py-7">
        <div className="rounded-lg bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-800 ring-1 ring-inset ring-amber-100">
          You are scoring the {STAGE_LABELS[stage].toLowerCase()} itself. This is only here
          to ground the conversation — grade what happens in the room.
        </div>

        <div>
          <p className="text-sm font-medium text-slate-700">
            {app.resume_highlights.headline}
          </p>
          <ul className="mt-3 space-y-3">
            {app.resume_highlights.experience.map((job) => (
              <li key={`${job.org}-${job.role}`}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-800">
                    {job.role} · {job.org}
                  </span>
                  <span className="text-xs text-slate-400">{job.dates}</span>
                </div>
                <ul className="mt-1 list-disc space-y-1 pl-5">
                  {job.bullets.map((bullet) => (
                    <li key={bullet} className="text-sm leading-relaxed text-slate-600">
                      {bullet}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            From their application
          </div>
          <ul className="space-y-3">
            {app.responses.map((response) => (
              <li key={response.prompt_id}>
                <p className="text-xs font-medium text-slate-500">{response.prompt}</p>
                <p className="mt-0.5 text-sm leading-relaxed text-slate-600">
                  {response.answer}
                </p>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Card>
  )
}
