import { useEffect, useMemo, useState } from 'react'
import type { Application, Stage, User } from '../types'
import { HEAR_ABOUT_LABELS, ROUND_CONFIG, STAGE_LABELS, VOTE_LEVELS, reviewCategories } from '../types'
import {
  Avatar,
  Drawer,
  StageBadge,
  StatusBadge,
  formatDate,
  getVoteButtonClasses,
} from './ui'
import { XIcon } from './icons'
import { HeadshotLightbox } from './HeadshotLightbox'
import { useSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import { listReviews } from '../api/applications'
import { DeliberationResumePanel } from './deliberation/DeliberationResumePanel'
import { Spinner } from './ui'
import { getRoundReviewNotes } from '../api/scoring'
import { castDeliberationVote, getMyDeliberationVotes, type DeliberationVote } from '../api/deliberation'
import { WordCloud } from './WordCloud'
import { extractKeywords, type WordFrequency } from '../lib/wordCloud'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { adjustedScoresQuery, applicationsQuery, deliberationDetailQuery, referralsQuery } from '../lib/queries'

interface Props {
  application: Application
  users: User[]
  onClose: () => void
}

const REVIEW_ROUNDS: Stage[] = ['coffee_chat', 'group_showcase', 'final_round']

/**
 * How long a fetched materials payload is trusted. Its resume link is signed
 * for an hour, so this stays well inside that; Deliberation uses the same
 * cache entry (deliberationDetailQuery) with its own 30-minute window.
 */
const MATERIALS_STALE_MS = 30 * 60_000


export default function ApplicationDrawer({
  application: app,
  users,
  onClose,
}: Props) {
  const { role, user } = useSession()
  const { cycle } = useCycle()
  const isAdmin = role === 'admin'

  // Which applicant the full-size headshot is open for. Stored by id rather than
  // as a boolean so switching applicants can never leave someone else's photo up.
  const [headshotOpenFor, setHeadshotOpenFor] = useState<string | null>(null)
  const showHeadshot = headshotOpenFor === app.id

  const queryClient = useQueryClient()
  /**
   * The full-size headshot failed to load, most likely because the roster's
   * signed URL (1 hour) expired. The lightbox already shows its fallback; this
   * decides whether to recover.
   */
  function handleHeadshotError() {
    if (!cycle) {
      return
    }
    // The roster's own key (lib/queries.ts), not a second spelling of it: this
    // has to target the entry the roster actually holds, or the refetch below
    // refreshes nothing.
    const { queryKey } = applicationsQuery(cycle.id)
    const signedAt = queryClient.getQueryState(queryKey)?.dataUpdatedAt ?? 0

    if (Date.now() - signedAt < 55 * 60 * 1000) {
      return
    }

    queryClient.refetchQueries({ queryKey })
}

  // The scorecard follows the candidate's own round for everyone; the round is
  // shown to members too (only the round filter and status stay admin-only).
  const scorecardStage: Stage = app.stage
  const isReviewRound = REVIEW_ROUNDS.includes(scorecardStage)
  const isApplicationRound = scorecardStage === 'application'

  /**
   * The drawer's reads, cached.
   *
   * Only two of these are about the applicant. The rest — referrals, the
   * round's note corpus, the adjusted scores, this reviewer's votes — are
   * scoped to the CYCLE and filtered down to one candidate in the browser, so
   * every one was re-fetched whole on every open. Walking twenty applicants off
   * the roster, which is the normal way to use this screen, meant a hundred
   * requests for data that barely changes, against a Worker budget the app is
   * already economising on (main.tsx).
   *
   * Keyed per applicant where the answer is per applicant, per cycle where it
   * is not, so reopening someone is free and the cycle-wide reads are fetched
   * once between them. Referrals share the roster's own key — and the drawer
   * opens from the roster, so that one is usually already in hand.
   */
  const { data: reviews } = useQuery({
    queryKey: ['reviews', app.id],
    queryFn: () => listReviews(app.id),
  })
  /**
   * Resume and written responses, for admins, in every round (#167).
   *
   * Both come from the admin-only deliberation detail read, which signs the
   * resume link server-side. It is fetched only once the admin opens the
   * section: the drawer used to pull every essay on open, and walking the
   * roster in the Application round — the round with the most candidates —
   * made that the heaviest thing on the screen. Keyed by applicant, so opening
   * someone else starts collapsed again.
   */
  const [materialsOpenFor, setMaterialsOpenFor] = useState<string | null>(null)
  const materialsOpen = isAdmin && materialsOpenFor === app.id
  const { data: materials, isLoading: materialsLoading, isError: materialsError } = useQuery({
    ...deliberationDetailQuery(app.id),
    enabled: materialsOpen,
    staleTime: MATERIALS_STALE_MS,
    gcTime: MATERIALS_STALE_MS,
  })
  async function openResume(): Promise<string | null> {
    // Re-checked at the click: the drawer can stay open past the link's hour.
    const detail = await queryClient.fetchQuery({
      ...deliberationDetailQuery(app.id),
      staleTime: MATERIALS_STALE_MS,
      gcTime: MATERIALS_STALE_MS,
    })
    return detail.resumeUrl
  }
  const { data: referrals } = useQuery({
    ...referralsQuery(cycle?.id),
    enabled: isApplicationRound && !!cycle,
  })
  // Aggregate note text across the round powers the word cloud (target = this
  // candidate, corpus = everyone else). Staff-only security-definer RPC.
  // The whole round's note text, for the word cloud's corpus. The most
  // expensive read here and the least applicant-specific, so caching it per
  // round is where most of the saving is.
  const { data: roundNotes } = useQuery({
    queryKey: ['round-review-notes', cycle?.id, scorecardStage],
    queryFn: () =>
      // Group showcase and final round are graded as one cohort, so its corpus
      // is both rounds' notes together.
      scorecardStage === 'group_showcase'
        ? Promise.all([
            getRoundReviewNotes(cycle!.id, 'group_showcase'),
            getRoundReviewNotes(cycle!.id, 'final_round'),
          ]).then(([a, b]) => [...a, ...b])
        : getRoundReviewNotes(cycle!.id, scorecardStage),
    enabled: isReviewRound && !!cycle,
  })
  const { data: adjusted } = useQuery({
    ...adjustedScoresQuery(cycle?.id, scorecardStage),
    enabled: isReviewRound && !!cycle,
  })
  const { data: adjustedFinalRound } = useQuery({
    ...adjustedScoresQuery(cycle?.id, 'final_round'),
    enabled: scorecardStage === 'group_showcase' && !!cycle,
  })

  const [selectedTerm, setSelectedTerm] = useState<WordFrequency | null>(null)

  const nameById = useMemo(() => new Map(users.map((u) => [u.id, u.full_name])), [users])
  const nameFor = (id: string) => nameById.get(id) ?? 'Unknown'

  // Only the signed-in reviewer's own notes for this round — never colleagues'.
  const myReviews = useMemo(
    () => (reviews ?? []).filter((r) => r.reviewer_id === user?.id && (scorecardStage === 'group_showcase' ? r.stage === 'group_showcase' || r.stage === 'final_round' : r.stage === scorecardStage)),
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
  const myScoreFinalRound = useMemo(
    () => (adjustedFinalRound ?? []).find((a) => a.application_id === app.id) ?? null,
    [adjustedFinalRound, app.id],
  )
  const keywords = useMemo(() => {
    if (!isReviewRound) return []
    const rows = roundNotes ?? []
    const target = rows.filter((r) => r.application_id === app.id).map((r) => r.notes)
    if (target.length === 0) return []
    const corpus = rows.filter((r) => r.application_id !== app.id).map((r) => [r.notes])
    return extractKeywords(target, { corpus, pos: true, sentiment: true })
  }, [isReviewRound, roundNotes, app.id])

  const [savingVote, setSavingVote] = useState(false)
  const [voteMsg, setVoteMsg] = useState<string | null>(null)

  useEffect(() => {
    setVoteMsg(null)
  }, [app.id])

  // This reviewer's votes for the whole cycle, filtered to one candidate below
  // — so it is per (cycle, reviewer), not per applicant.
  const { data: myVotes, refetch: refetchVotes } = useQuery<DeliberationVote[]>({
    queryKey: ['my-deliberation-votes', cycle?.id, user?.id],
    queryFn: () => getMyDeliberationVotes(cycle!.id, user!.id),
    enabled: !!cycle && !!user,
  })

  const existingVote = useMemo(() => {
    const v = (myVotes ?? []).find(
      (vote) => vote.application_id === app.id && vote.stage === scorecardStage,
    )
    return v?.score ?? null
  }, [myVotes, app.id, scorecardStage])

  async function handleVote(score: number) {
    if (!user || !cycle || savingVote) return
    setSavingVote(true)
    setVoteMsg(null)
    try {
      await castDeliberationVote({
        cycleId: cycle.id,
        applicationId: app.id,
        userId: user.id,
        stage: scorecardStage,
        score,
      })
      await refetchVotes()
      // Deliberation's vote-adjusted scores are cached now, not refetched per
      // visit; mark them stale so the next look at that screen includes this
      // vote. Nothing is fetched here unless that screen is open.
      queryClient.invalidateQueries({ queryKey: ['deliberation-adjusted-scores', cycle.id] })
      const level = VOTE_LEVELS.find((l) => l.score === score)
      setVoteMsg(`Vote saved: ${level?.label ?? score}`)
    } catch (err: any) {
      setVoteMsg(err.message || 'Failed to submit vote')
    } finally {
      setSavingVote(false)
    }
  }

  return (
    <Drawer
      label={`${app.full_name} application`}
      onClose={onClose}
      className="max-w-xl overflow-y-auto"
    >
        <div className="sticky top-0 z-10 border-b border-slate-200 bg-white px-6 py-5">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              {/* Always clickable: with no headshot the lightbox says so, rather than the click doing nothing */}
              <button
                type="button"
                onClick={() => setHeadshotOpenFor(app.id)}
                className="shrink-0 cursor-zoom-in rounded-full transition hover:ring-2 hover:ring-bruin-300 hover:ring-offset-2 focus-visible:ring-2 focus-visible:ring-bruin-400 focus-visible:ring-offset-2 focus-visible:outline-none"
                title="View headshot"
                aria-label={`View ${app.full_name}'s headshot`}
              >
                <Avatar name={app.full_name} headshotUrl={app.headshot_url} />
              </button>
              <div>
                <h2 className="font-display text-xl font-semibold text-bruin-900">{app.full_name}</h2>
                <p className="text-sm text-slate-500">
                  {[app.major, `Class of ${app.grad_year}`].filter(Boolean).join(' · ')}
                  {' · '}
                  {/* The only place a missing GPA is visible to an admin. The webhook
                      records one it could not read as null rather than refusing the
                      submission, so without this the application looks complete. */}
                  {app.gpa === null ? (
                    <span className="font-medium text-amber-700">GPA not reported</span>
                  ) : (
                    `GPA ${app.gpa.toFixed(2)}`
                  )}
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

          {/* Where they heard about TBG. Collected on every application, served
              on every payload that feeds this drawer, and until now rendered
              nowhere a staff member could see it. It says nothing about who the
              applicant is, so it shows whether or not names do. */}
          {app.hear_about && app.hear_about.length > 0 && (
            <p className="mt-2 text-xs text-slate-400">
              Heard via {app.hear_about.map((h) => HEAR_ABOUT_LABELS[h] ?? h).join(' · ')}
            </p>
          )}
        </div>

        <div className="flex-1 space-y-7 px-6 py-6">
          {/* Deliberation phase voting for members and admins */}
          {cycle?.current_phase === 'deliberation' && (
            <section className="rounded-2xl border border-bruin-200 bg-bruin-50/60 p-4 shadow-xs">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-bruin-900">
                    Deliberation vote
                  </h3>
                  <p className="text-xs text-slate-500">{STAGE_LABELS[scorecardStage]}</p>
                </div>
                {existingVote ? (
                  <span className="rounded-full bg-bruin-800 px-2.5 py-0.5 text-xs font-semibold text-white">
                    Voted: {VOTE_LEVELS.find((v) => v.score === existingVote)?.label}
                  </span>
                ) : (
                  <span className="rounded-full bg-slate-100 border border-slate-200 px-2.5 py-0.5 text-xs font-medium text-slate-400">
                    Vote: N/A
                  </span>
                )}
              </div>

              <div className="mt-3 grid grid-cols-5 gap-2">
                {VOTE_LEVELS.map((level) => {
                  const isSelected = existingVote === level.score
                  return (
                    <button
                      key={level.score}
                      type="button"
                      disabled={savingVote}
                      onClick={() => handleVote(level.score)}
                      className={`flex flex-col items-center justify-center rounded-xl border p-2 text-center transition-all cursor-pointer ${getVoteButtonClasses(level.score, isSelected)}`}
                    >
                      <span className="text-base font-bold">
                        {level.score}
                      </span>
                      <span className="mt-0.5 text-[10px] font-semibold tracking-wide opacity-90">
                        {level.label}
                      </span>
                    </button>
                  )
                })}
              </div>
              {voteMsg && (
                <p className="mt-2 text-xs font-medium text-bruin-700">{voteMsg}</p>
              )}
            </section>
          )}

          {/* Admin-only: who is on the hook for grading this candidate. Gated on
              there actually being someone — reviewers are assigned from the
              group showcase onward, so in the application and coffee-chat
              rounds this used to render a heading with nothing beneath it. */}
          {isAdmin && app.assigned_reviewer_ids.length > 0 && (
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


          {/* Application round: referrals. Admins reach the resume and written
              responses under Application materials below. */}
          {isApplicationRound && (
            <>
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
              {scorecardStage === 'group_showcase' && (
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 mb-2">
                  Group Showcase Grading
                </h3>
              )}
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

              {scorecardStage === 'group_showcase' && (
                <>
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 mt-6 mb-2">
                    Final Round Grading
                  </h3>
                  <section className="grid grid-cols-2 gap-3">
                    <ScoreTile
                      label="Round average"
                      value={myScoreFinalRound?.raw_mean ?? null}
                      hint={
                        myScoreFinalRound?.n_reviews
                          ? `${myScoreFinalRound.n_reviews} review${myScoreFinalRound.n_reviews === 1 ? '' : 's'}`
                          : 'No complete reviews'
                      }
                    />
                    <ScoreTile
                      label="Bias-adjusted"
                      value={myScoreFinalRound?.adjusted_mean ?? null}
                      hint={adjustmentHint(myScoreFinalRound?.adjustment ?? null)}
                    />
                  </section>
                </>
              )}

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
                        {scorecardStage === 'group_showcase' && (
                          <div className="mb-2 text-xs font-bold text-bruin-900">
                            {STAGE_LABELS[review.stage]}
                          </div>
                        )}
                        <div className="flex flex-wrap gap-1.5">
                          {reviewCategories(review.stage, review.scores).map((category) => (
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

          {isAdmin && (
            <section>
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Application materials
                </h3>
                <button
                  type="button"
                  onClick={() => setMaterialsOpenFor(materialsOpen ? null : app.id)}
                  aria-expanded={materialsOpen}
                  className="text-xs font-medium text-bruin-700 hover:underline"
                >
                  {materialsOpen ? 'Hide' : 'Show resume and written responses'}
                </button>
              </div>

              {materialsOpen &&
                (materialsLoading ? (
                  <div className="mt-3">
                    <Spinner label="Loading application materials" />
                  </div>
                ) : materialsError || !materials ? (
                  <p className="mt-2 text-sm text-danger-fg">Could not load this applicant's materials.</p>
                ) : (
                  <>
                    {materials.resumeUrl ? (
                      <DeliberationResumePanel
                        candidateName={app.full_name}
                        onOpen={openResume}
                        caption="The resume as submitted, name included."
                      />
                    ) : (
                      <p className="mt-2 text-sm text-slate-500">No resume on file.</p>
                    )}
                    {materials.responses.length > 0 ? (
                      <dl className="mt-4 space-y-4">
                        {materials.responses.map((response) => (
                          <div key={response.prompt_id}>
                            <dt className="text-sm font-medium text-slate-700">{response.prompt}</dt>
                            <dd className="mt-1 whitespace-pre-line text-sm leading-relaxed text-slate-600">
                              {response.answer}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    ) : (
                      <p className="mt-3 text-sm text-slate-500">No written responses.</p>
                    )}
                  </>
                ))}
            </section>
          )}
        </div>

      {showHeadshot && (
        <HeadshotLightbox
          url={app.headshot_url}
          name={app.full_name}
          onClose={() => setHeadshotOpenFor(null)}
          onError={handleHeadshotError}
        />
      )}
    </Drawer>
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
        <div className="mt-1 text-sm text-slate-400">N/A</div>
      ) : (
        <div className="mt-1 text-sm font-semibold tabular text-slate-700">{value.toFixed(1)}</div>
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
