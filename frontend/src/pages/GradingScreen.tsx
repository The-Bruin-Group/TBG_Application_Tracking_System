import { useEffect, useMemo, useState } from 'react'
import { listGradingQueue, listReviewsByReviewer, saveReview } from '../mock/api'
import { PROMPT_IDS } from '../mock/data'
import { useSession } from '../context/SessionContext'
import type { Application, Review } from '../types'
import { STAGE_LABELS, isComplete, overallScore } from '../types'
import { useAsync } from '../components/useAsync'
import {
  Avatar,
  Card,
  EmptyState,
  ProgressBar,
  ScoreInput,
  Spinner,
  StageBadge,
  formatDate,
} from '../components/ui'

/**
 * The grading surface, used by both members and admins.
 *
 * Left rail is the queue — assigned applicants for a member, the full pool for an
 * admin. Right pane is resume + written responses with a score on each.
 * Demographics are never fetched here: `listGradingQueue` strips them so they
 * cannot influence a grade.
 */
export default function GradingScreen() {
  const { user, role } = useSession()

  const { data: apps, loading } = useAsync<Application[]>(
    () => listGradingQueue(user.id, role),
    [user.id, role],
  )
  const {
    data: myReviews,
    loading: reviewsLoading,
    refetch,
  } = useAsync<Review[]>(() => listReviewsByReviewer(user.id), [user.id])

  const [selectedId, setSelectedId] = useState<string | null>(null)

  /** Review for the applicant's *current* stage — the one being graded now. */
  const reviewFor = useMemo(() => {
    const stageByAppId = new Map((apps ?? []).map((a) => [a.id, a.stage]))
    const map = new Map<string, Review>()
    for (const review of myReviews ?? []) {
      if (stageByAppId.get(review.application_id) === review.stage) {
        map.set(review.application_id, review)
      }
    }
    return map
  }, [myReviews, apps])

  const queue = useMemo(() => {
    return (apps ?? []).map((app) => {
      const review = reviewFor.get(app.id) ?? null
      const done = review ? review.submitted_at !== null && isComplete(review, PROMPT_IDS) : false
      return { app, review, done }
    })
  }, [apps, reviewFor])

  const remaining = queue.filter((q) => !q.done).length

  // Land on the first ungraded applicant rather than an empty pane.
  useEffect(() => {
    if (selectedId || queue.length === 0) return
    setSelectedId((queue.find((q) => !q.done) ?? queue[0]).app.id)
  }, [queue, selectedId])

  const selected = queue.find((q) => q.app.id === selectedId) ?? null

  if (loading || reviewsLoading) {
    return (
      <Card>
        <Spinner label="Loading your queue" />
      </Card>
    )
  }

  if (queue.length === 0) {
    return (
      <Card>
        <EmptyState
          title="Nothing assigned to you yet"
          hint="Applicants show up here as soon as an admin assigns them to you."
        />
      </Card>
    )
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[20rem_1fr]">
      <aside className="space-y-3">
        <Card className="px-4 py-3">
          <div className="flex items-baseline justify-between">
            <span className="text-sm font-semibold text-slate-900">Your queue</span>
            <span className="text-xs text-slate-500">
              {queue.length - remaining} / {queue.length} done
            </span>
          </div>
          <div className="mt-2">
            <ProgressBar
              total={queue.length}
              segments={[
                {
                  value: queue.length - remaining,
                  className: 'bg-emerald-500',
                  label: 'Complete',
                },
                { value: remaining, className: 'bg-slate-300', label: 'Remaining' },
              ]}
            />
          </div>
        </Card>

        <Card className="divide-y divide-slate-100 overflow-hidden">
          {queue.map(({ app, review, done }) => {
            const active = app.id === selectedId
            return (
              <button
                key={app.id}
                onClick={() => setSelectedId(app.id)}
                className={`flex w-full items-center gap-2.5 px-3 py-2.5 text-left transition-colors ${
                  active ? 'bg-bruin-50' : 'hover:bg-slate-50'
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
            )
          })}
        </Card>
      </aside>

      {selected ? (
        <GradingPane
          key={selected.app.id}
          app={selected.app}
          review={selected.review}
          reviewerId={user.id}
          onSaved={refetch}
        />
      ) : null}
    </div>
  )
}

function GradingPane({
  app,
  review,
  reviewerId,
  onSaved,
}: {
  app: Application
  review: Review | null
  reviewerId: string
  onSaved: () => void
}) {
  const [resumeScore, setResumeScore] = useState<number | null>(review?.resume_score ?? null)
  const [responseScores, setResponseScores] = useState<Record<string, number | null>>(
    () => ({ ...(review?.response_scores ?? {}) }),
  )
  const [notes, setNotes] = useState(review?.notes ?? '')
  const [saving, setSaving] = useState<'draft' | 'submit' | null>(null)
  const [savedAt, setSavedAt] = useState<string | null>(review?.submitted_at ?? null)

  const scored = [resumeScore, ...app.responses.map((r) => responseScores[r.prompt_id])].filter(
    (n): n is number => typeof n === 'number',
  )
  const allScored = scored.length === app.responses.length + 1
  const running = scored.length ? scored.reduce((a, b) => a + b, 0) / scored.length : null

  async function persist(submit: boolean) {
    setSaving(submit ? 'submit' : 'draft')
    const saved = await saveReview({
      application_id: app.id,
      reviewer_id: reviewerId,
      stage: app.stage,
      resume_score: resumeScore,
      response_scores: responseScores,
      notes,
      submit,
    })
    setSavedAt(saved.submitted_at)
    setSaving(null)
    onSaved()
  }

  return (
    <div className="space-y-5">
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
          <div className="flex items-start gap-3">
            <Avatar name={app.full_name} />
            <div>
              <h2 className="text-lg font-semibold text-slate-900">{app.full_name}</h2>
              <p className="text-sm text-slate-500">
                {app.major} · Class of {app.grad_year} · GPA {app.gpa.toFixed(2)}
              </p>
              <p className="text-xs text-slate-400">
                Applied {formatDate(app.submitted_at)}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <StageBadge stage={app.stage} />
            <div className="text-right">
              <div className="text-2xl font-semibold text-slate-900">
                {running === null ? '—' : running.toFixed(1)}
              </div>
              <div className="text-[11px] uppercase tracking-wide text-slate-500">
                Running avg
              </div>
            </div>
          </div>
        </div>
      </Card>

      {/* Resume */}
      <Card>
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <h3 className="text-sm font-semibold text-slate-900">Resume</h3>
          <a
            href={app.resume_url}
            className="text-sm font-medium text-bruin-600 hover:underline"
          >
            Open PDF ↗
          </a>
        </div>

        <div className="grid gap-5 px-5 py-4 md:grid-cols-[1fr_16rem]">
          <div className="space-y-4">
            <p className="text-sm font-medium text-slate-700">
              {app.resume_highlights.headline}
            </p>
            <ul className="space-y-3">
              {app.resume_highlights.experience.map((job) => (
                <li key={`${job.org}-${job.role}`}>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-sm font-medium text-slate-800">
                      {job.role} · {job.org}
                    </span>
                    <span className="text-xs text-slate-400">{job.dates}</span>
                  </div>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4">
                    {job.bullets.map((bullet) => (
                      <li key={bullet} className="text-sm leading-relaxed text-slate-600">
                        {bullet}
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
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

          <div className="rounded-lg bg-slate-50 p-4">
            <ScoreInput
              label="Resume score"
              hint="1–5"
              value={resumeScore}
              onChange={setResumeScore}
              size="sm"
            />
            <p className="mt-2 text-xs leading-relaxed text-slate-500">
              Weigh demonstrated results over titles. A specific number beats a
              prestigious logo.
            </p>
          </div>
        </div>
      </Card>

      {/* Written responses */}
      <Card>
        <div className="border-b border-slate-200 px-5 py-3">
          <h3 className="text-sm font-semibold text-slate-900">Written responses</h3>
        </div>
        <div className="divide-y divide-slate-100">
          {app.responses.map((response) => (
            <div
              key={response.prompt_id}
              className="grid gap-4 px-5 py-4 md:grid-cols-[1fr_16rem]"
            >
              <div>
                <p className="text-sm font-medium text-slate-700">{response.prompt}</p>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
                  {response.answer}
                </p>
              </div>
              <div className="rounded-lg bg-slate-50 p-4">
                <ScoreInput
                  label="Score"
                  hint="1–5"
                  value={responseScores[response.prompt_id] ?? null}
                  onChange={(n) =>
                    setResponseScores((prev) => ({ ...prev, [response.prompt_id]: n }))
                  }
                  size="sm"
                />
              </div>
            </div>
          ))}
        </div>
      </Card>

      {/* Notes + save */}
      <Card>
        <div className="space-y-4 px-5 py-4">
          <div>
            <label htmlFor="review-notes" className="text-sm font-medium text-slate-700">
              Notes
            </label>
            <textarea
              id="review-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              placeholder="What stood out? Be specific enough that someone who wasn't there can follow your reasoning."
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none placeholder:text-slate-400 focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              onClick={() => persist(true)}
              disabled={!allScored || saving !== null}
              className="rounded-lg bg-bruin-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-bruin-700 disabled:cursor-not-allowed disabled:bg-slate-300"
            >
              {saving === 'submit' ? 'Submitting…' : 'Submit review'}
            </button>
            <button
              onClick={() => persist(false)}
              disabled={saving !== null}
              className="rounded-lg border border-slate-300 px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              {saving === 'draft' ? 'Saving…' : 'Save draft'}
            </button>

            {!allScored && (
              <span className="text-xs text-slate-500">
                Score all {app.responses.length + 1} dimensions to submit.
              </span>
            )}
            {allScored && savedAt && (
              <span className="text-xs text-emerald-600">
                Submitted {formatDate(savedAt)}
              </span>
            )}
          </div>
        </div>
      </Card>
    </div>
  )
}
