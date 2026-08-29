import { useEffect, useMemo, useState } from 'react'
import type { Application, Review, Stage, User } from '../types'
import { COHORT_STAGES, GPA_TYPE_LABELS, ROUND_CONFIG, STAGE_LABELS, STANDING_LABELS } from '../types'
import {
  Avatar,
  Button,
  RatingStars,
  StageBadge,
  StatusBadge,
  formatDate,
  formatDateTime,
} from './ui'
import { XIcon } from './icons'
import { useAsync } from './useAsync'
import { useSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import { getApplicationResponses, listReviews, listSlots } from '../api/applications'
import { getAdjustedScores, getRoundReviewNotes } from '../api/scoring'
import { listReferrals } from '../api/referrals'
import { WordCloud } from './WordCloud'
import { extractKeywords, type WordFrequency } from '../lib/wordCloud'

interface Props {
  application: Application
  users: User[]
  onClose: () => void
  /** Admin-only actions. Omitted for members, who can look but not move people. */
  onAdvance?: (id: string) => void
  onDecide?: (id: string, status: 'accepted' | 'rejected') => void
}

const REVIEW_ROUNDS: Stage[] = ['coffee_chat', 'group_showcase', 'final_round']

export default function ApplicationDrawer({
  application: app,
  users,
  onClose,
  onAdvance,
  onDecide,
}: Props) {
  const { role, user } = useSession()
  const { cycle } = useCycle()
  const isAdmin = role === 'admin'

  // The scorecard follows the candidate's own round for everyone; the round is
  // shown to members too (only the round filter and status stay admin-only).
  const scorecardStage: Stage = app.stage
  const isReviewRound = REVIEW_ROUNDS.includes(scorecardStage)
  const isApplicationRound = scorecardStage === 'application'

  const { data: reviews } = useAsync<Review[]>(() => listReviews(app.id), [app.id])
  // Written responses power the application round (and the decision fallback),
  // never the review-round scorecard — so skip the fetch there.
  const { data: responses } = useAsync(
    () => (!isReviewRound ? getApplicationResponses(app.id) : Promise.resolve([])),
    [app.id, isReviewRound],
  )
  const { data: referrals } = useAsync(
    () => (isApplicationRound && cycle ? listReferrals(cycle.id) : Promise.resolve([])),
    [isApplicationRound, cycle?.id],
  )
  // Aggregate note text across the round powers the word cloud (target = this
  // candidate, corpus = everyone else). Staff-only security-definer RPC.
  const { data: roundNotes } = useAsync(
    () => (isReviewRound && cycle ? getRoundReviewNotes(cycle.id, scorecardStage) : Promise.resolve([])),
    [isReviewRound, cycle?.id, scorecardStage],
  )
  const { data: adjusted } = useAsync(
    () => (isReviewRound && cycle ? getAdjustedScores(cycle.id, scorecardStage) : Promise.resolve([])),
    [isReviewRound, cycle?.id, scorecardStage],
  )

  const [selectedTerm, setSelectedTerm] = useState<WordFrequency | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const nameById = useMemo(() => new Map(users.map((u) => [u.id, u.full_name])), [users])
  const nameFor = (id: string) => nameById.get(id) ?? 'Unknown'

  // Only the signed-in reviewer's own notes for this round — never colleagues'.
  const myReviews = useMemo(
    () => (reviews ?? []).filter((r) => r.reviewer_id === user?.id && r.stage === scorecardStage),
    [reviews, user?.id, scorecardStage],
  )
  const appReferrals = useMemo(
    () => (referrals ?? []).filter((r) => r.application_id === app.id),
    [referrals, app.id],
  )
  const myScore = useMemo(
    () => (adjusted ?? []).find((a) => a.application_id === app.id) ?? null,
    [adjusted, app.id],
  )
  const keywords = useMemo(() => {
    if (!isReviewRound) return []
    const rows = roundNotes ?? []
    const target = rows.filter((r) => r.application_id === app.id).map((r) => r.notes)
    if (target.length === 0) return []
    const corpus = rows.filter((r) => r.application_id !== app.id).map((r) => [r.notes])
    return extractKeywords(target, { corpus, pos: true, sentiment: true })
  }, [isReviewRound, roundNotes, app.id])

  const isFinalStage = app.stage === 'decision'
  const nextStage = COHORT_STAGES[COHORT_STAGES.indexOf(app.stage) + 1]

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
              <Avatar name={app.full_name} headshotUrl={app.headshot_url} />
              <div>
                <h2 className="font-display text-xl font-semibold text-bruin-900">{app.full_name}</h2>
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
              <XIcon className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            {/* Round is shown to everyone; status stays admin-only. */}
            <StageBadge stage={app.stage} />
            {isAdmin && <StatusBadge status={app.status} />}
            <span className="text-xs text-slate-400">Applied {formatDate(app.submitted_at)}</span>
          </div>
        </div>

        <div className="flex-1 space-y-7 px-6 py-6">
          {isAdmin && (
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
          )}

          <SlotsSection appId={app.id} />

          {/* Application round: the written responses and referrals. */}
          {isApplicationRound && (
            <>
              {responses && responses.length > 0 && (
                <section>
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Written responses
                  </h3>
                  <dl className="mt-2 space-y-4">
                    {responses.map((response) => (
                      <div key={response.prompt_id}>
                        <dt className="text-sm font-medium text-slate-700">{response.prompt}</dt>
                        <dd className="mt-1 text-sm leading-relaxed text-slate-600">
                          {response.answer}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
              )}

              <section>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Referrals
                </h3>
                {appReferrals.length > 0 ? (
                  <ul className="mt-2 space-y-3">
                    {appReferrals.map((r) => (
                      <li key={r.id} className="rounded-lg border border-slate-200 p-3">
                        <div className="flex items-center gap-2">
                          <Avatar name={r.author_name} size="sm" />
                          <span className="text-sm font-medium text-slate-800">{r.author_name}</span>
                        </div>
                        <p className="mt-1.5 text-sm leading-relaxed text-slate-600">{r.body}</p>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 text-sm text-slate-500">No referrals for this candidate.</p>
                )}
              </section>
            </>
          )}

          {/* Review rounds: personal notes, the aggregate word cloud, and scores. */}
          {isReviewRound && (
            <>
              <section className="grid grid-cols-2 gap-3">
                <ScoreTile
                  label="Round average"
                  value={myScore?.raw_mean ?? null}
                  hint={
                    myScore?.n_reviews
                      ? `${myScore.n_reviews} review${myScore.n_reviews === 1 ? '' : 's'}`
                      : 'No complete reviews'
                  }
                />
                <ScoreTile
                  label="Bias-adjusted"
                  value={myScore?.adjusted_mean ?? null}
                  hint={adjustmentHint(myScore?.adjustment ?? null)}
                />
              </section>

              {keywords.length > 0 && (
                <section>
                  <WordCloud
                    words={keywords}
                    selectedWord={selectedTerm}
                    onSelectWord={setSelectedTerm}
                  />
                </section>
              )}

              <section>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Your notes
                </h3>
                {myReviews.length > 0 ? (
                  <div className="mt-2 space-y-4">
                    {myReviews.map((review) => (
                      <div key={review.id}>
                        <div className="flex flex-wrap gap-1.5">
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
                              <p className="text-sm leading-relaxed text-slate-600">
                                <HighlightedText text={text} terms={selectedTerm?.surfaceForms ?? null} />
                              </p>
                            </div>
                          )
                        })}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="mt-2 text-sm text-slate-500">
                    You haven&rsquo;t recorded notes for this round yet.
                  </p>
                )}
              </section>
            </>
          )}

          {/* Decision (or any other) stage keeps the written responses fallback. */}
          {!isApplicationRound && !isReviewRound && responses && responses.length > 0 && (
            <section>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Written responses
              </h3>
              <dl className="mt-2 space-y-4">
                {responses.map((response) => (
                  <div key={response.prompt_id}>
                    <dt className="text-sm font-medium text-slate-700">{response.prompt}</dt>
                    <dd className="mt-1 text-sm leading-relaxed text-slate-600">{response.answer}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
        </div>

        {(onAdvance || onDecide) && (
          <div className="sticky bottom-0 flex items-center gap-2 border-t border-slate-200 bg-white px-6 py-4">
            {onAdvance && !isFinalStage && nextStage && (
              <Button variant="gold" size="sm" onClick={() => onAdvance(app.id)}>
                Advance to {STAGE_LABELS[nextStage]}
              </Button>
            )}
            {onDecide && isFinalStage && app.status === 'in_progress' && (
              <>
                <Button variant="primary" size="sm" onClick={() => onDecide(app.id, 'accepted')}>
                  Accept
                </Button>
                <Button variant="danger" size="sm" onClick={() => onDecide(app.id, 'rejected')}>
                  Reject
                </Button>
              </>
            )}
          </div>
        )}
      </aside>
    </div>
  )
}

/** Scheduled coffee-chat / interview slots, loaded lazily per application. */
function SlotsSection({ appId }: { appId: string }) {
  const { data: slots } = useAsync(() => listSlots(appId), [appId])
  if (!slots || slots.length === 0) return null
  return (
    <section>
      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Scheduled</h3>
      <ul className="mt-2 space-y-2">
        {slots.map((slot) => (
          <li key={slot.id} className="rounded-lg border border-slate-200 px-3 py-2 text-sm">
            <div className="font-medium text-slate-800">{STAGE_LABELS[slot.stage]}</div>
            <div className="text-slate-500">
              {formatDateTime(slot.scheduled_at)} · {slot.location}
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}

function adjustmentHint(adjustment: number | null): string {
  if (adjustment === null) return 'vs. average'
  const rounded = Math.round(adjustment * 10) / 10
  if (rounded === 0) return 'no bias correction'
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(1)} vs. average`
}

/** A single round score with a supporting caption. */
function ScoreTile({
  label,
  value,
  hint,
}: {
  label: string
  value: number | null
  hint: string
}) {
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/60 px-4 py-3">
      <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">{label}</div>
      {value === null ? (
        <div className="mt-1 text-sm text-slate-400">Not scored</div>
      ) : (
        <div className="mt-1 flex items-center gap-2">
          <RatingStars value={value} />
          <span className="text-sm font-semibold tabular text-slate-700">{value.toFixed(1)}</span>
        </div>
      )}
      <div className="mt-1 text-[11px] text-slate-400">{hint}</div>
    </div>
  )
}

/** One scored dimension, compact enough to sit several-across in the drawer. */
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

/** Highlights the selected word-cloud term's surface forms within a note. */
function HighlightedText({ text, terms }: { text: string; terms: string[] | null }) {
  if (!terms || terms.length === 0 || !text) return <>{text}</>
  const lookup = new Set(terms.map((t) => t.toLowerCase()))
  const escaped = [...terms]
    .sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')
  const parts = text.split(new RegExp(`(${escaped})`, 'gi'))
  return (
    <>
      {parts.map((part, i) =>
        lookup.has(part.toLowerCase()) ? (
          <mark key={i} className="bg-gold-200 text-gold-900 font-semibold px-0.5 rounded">
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  )
}
