import { useEffect, useMemo } from 'react'
import type { Application, Review, User } from '../types'
import { GPA_TYPE_LABELS, STAGE_LABELS, STAGE_ORDER, STANDING_LABELS, overallScore } from '../types'
import { ROUND_CONFIG } from '../mock/data'
import {
  Avatar,
  RatingStars,
  StageBadge,
  StatusBadge,
  formatDate,
  formatDateTime,
} from './ui'
import { useAsync } from './useAsync'
import { listReviews, listSlots } from '../mock/api'

interface Props {
  application: Application
  users: User[]
  onClose: () => void
  /** Admin-only actions. Omitted for members, who can look but not move people. */
  onAdvance?: (id: string) => void
  onDecide?: (id: string, status: 'accepted' | 'rejected') => void
}

export default function ApplicationDrawer({
  application: app,
  users,
  onClose,
  onAdvance,
  onDecide,
}: Props) {
  const { data: reviews } = useAsync<Review[]>(() => listReviews(app.id), [app.id])
  const { data: slots } = useAsync(() => listSlots(app.id), [app.id])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const nameById = useMemo(
    () => new Map(users.map((u) => [u.id, u.full_name])),
    [users],
  )
  const nameFor = (id: string) => nameById.get(id) ?? 'Unknown'
  const isFinalStage = app.stage === 'decision'
  const nextStage = STAGE_ORDER[STAGE_ORDER.indexOf(app.stage) + 1]

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <button
        className="absolute inset-0 bg-slate-900/25"
        onClick={onClose}
        aria-label="Close details"
      />

      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`${app.full_name} application`}
        className="relative flex h-full w-full max-w-xl flex-col overflow-y-auto bg-white shadow-xl"
      >
        <div className="sticky top-0 z-10 border-b border-slate-200 bg-white px-6 py-5">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <Avatar name={app.full_name} />
              <div>
                <h2 className="text-lg font-semibold text-slate-900">{app.full_name}</h2>
                <p className="text-sm text-slate-500">
                  {[
                    app.major,
                    app.standing && STANDING_LABELS[app.standing],
                    `Class of ${app.grad_year}`,
                    `${app.gpa_type ? GPA_TYPE_LABELS[app.gpa_type] : 'GPA'} ${app.gpa.toFixed(2)}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                <p className="text-sm text-slate-500">{app.email}</p>
              </div>
            </div>
            <button
              onClick={onClose}
              className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              aria-label="Close"
            >
              ✕
            </button>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <StageBadge stage={app.stage} />
            <StatusBadge status={app.status} />
            <span className="text-xs text-slate-400">
              Applied {formatDate(app.submitted_at)}
            </span>
          </div>
        </div>

        <div className="flex-1 space-y-7 px-6 py-6">
          <section>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Assigned reviewers
            </h3>
            <div className="mt-2 flex flex-wrap gap-2">
              {app.assigned_reviewer_ids.map((id) => {
                const name = nameFor(id)
                return (
                  <span
                    key={id}
                    className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 py-1 pl-1 pr-3 text-sm text-slate-700"
                  >
                    <Avatar name={name} size="sm" />
                    {name}
                  </span>
                )
              })}
            </div>
          </section>

          {slots && slots.length > 0 && (
            <section>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Scheduled
              </h3>
              <ul className="mt-2 space-y-2">
                {slots.map((slot) => (
                  <li
                    key={slot.id}
                    className="rounded-lg border border-slate-200 px-3 py-2 text-sm"
                  >
                    <div className="font-medium text-slate-800">
                      {STAGE_LABELS[slot.stage]}
                    </div>
                    <div className="text-slate-500">
                      {formatDateTime(slot.scheduled_at)} · {slot.location}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Resume
            </h3>
            <div className="mt-2 flex items-center gap-3 text-sm text-slate-700">
              <a href={app.resume_url} className="font-medium text-bruin-600 hover:underline">
                View resume PDF
              </a>
              {app.name_blocked_resume_url && (
                <a href={app.name_blocked_resume_url} className="font-medium text-bruin-600 hover:underline">
                  View name-blocked resume
                </a>
              )}
            </div>
          </section>

          <section>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Written responses
            </h3>
            <dl className="mt-2 space-y-4">
              {app.responses.map((response) => (
                <div key={response.prompt_id}>
                  <dt className="text-sm font-medium text-slate-700">{response.prompt}</dt>
                  <dd className="mt-1 text-sm leading-relaxed text-slate-600">
                    {response.answer}
                  </dd>
                </div>
              ))}
            </dl>
          </section>

          <section>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Reviews
            </h3>
            {reviews && reviews.length > 0 ? (
              <ul className="mt-2 divide-y divide-slate-100">
                {reviews.map((review) => (
                  <li key={review.id} className="py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-medium text-slate-800">
                        {nameFor(review.reviewer_id)}
                        <span className="ml-2 font-normal text-slate-400">
                          {STAGE_LABELS[review.stage]}
                        </span>
                        {!review.submitted_at && (
                          <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-700">
                            Draft
                          </span>
                        )}
                      </span>
                      <RatingStars value={overallScore(review)} />
                    </div>

                    {/* Per-category breakdown — the point of scoring separately.
                        Categories depend on the round the review was for. */}
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {ROUND_CONFIG[review.stage].categories.map((category) => (
                        <ScoreChip
                          key={category.id}
                          label={category.label}
                          value={review.scores[category.id] ?? null}
                        />
                      ))}
                    </div>

                    {ROUND_CONFIG[review.stage].noteFields.map((field) => {
                      const text = review.note_fields[field.id]
                      if (!text) return null
                      const labelled = ROUND_CONFIG[review.stage].noteFields.length > 1
                      return (
                        <div key={field.id} className="mt-1.5">
                          {labelled && (
                            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                              {field.label}
                            </div>
                          )}
                          <p className="text-sm text-slate-600">{text}</p>
                        </div>
                      )
                    })}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-slate-500">No reviews yet.</p>
            )}
          </section>
        </div>

        {(onAdvance || onDecide) && (
          <div className="sticky bottom-0 flex items-center gap-2 border-t border-slate-200 bg-white px-6 py-4">
            {onAdvance && !isFinalStage && nextStage && (
              <button
                onClick={() => onAdvance(app.id)}
                className="rounded-lg bg-bruin-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-bruin-700"
              >
                Advance to {STAGE_LABELS[nextStage]}
              </button>
            )}
            {onDecide && isFinalStage && app.status === 'in_progress' && (
              <>
                <button
                  onClick={() => onDecide(app.id, 'accepted')}
                  className="rounded-lg bg-emerald-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-emerald-700"
                >
                  Accept
                </button>
                <button
                  onClick={() => onDecide(app.id, 'rejected')}
                  className="rounded-lg border border-slate-300 px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Reject
                </button>
              </>
            )}
          </div>
        )}
      </aside>
    </div>
  )
}

/** One scored dimension, compact enough to sit four-across in the drawer. */
function ScoreChip({ label, value }: { label: string; value: number | null }) {
  return (
    <span
      className={`rounded px-1.5 py-0.5 text-[11px] font-medium capitalize ${
        value === null ? 'bg-slate-100 text-slate-400' : 'bg-bruin-50 text-bruin-700'
      }`}
    >
      {label} {value ?? '—'}
    </span>
  )
}
