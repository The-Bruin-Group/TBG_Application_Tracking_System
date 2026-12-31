import { useEffect, useMemo, useState } from 'react'
import type { Application, Stage, User } from '../types'
import { COHORT_STAGES, HEAR_ABOUT_LABELS, ROUND_CONFIG, STAGE_LABELS, VOTE_LABELS, isLiveRound, reviewCategories, roundLabel, type VoteChoice } from '../types'
import {
  Avatar,
  Drawer,
  StatusBadge,
  formatDate,
} from './ui'
import { XIcon } from './icons'
import { HeadshotLightbox } from './HeadshotLightbox'
import { ReferButton } from './ReferralCell'
import { useSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import { listReviews } from '../api/applications'
import { DeliberationResumePanel } from './deliberation/DeliberationResumePanel'
import { LoadWarning, Spinner } from './ui'
import { failedLoads } from '../lib/failedLoads'
import { isVoteOpen, voteRound } from '../lib/deliberationVotes'
import { getRoundReviewNotes, type AdjustedScore } from '../api/scoring'
import { castDeliberationVote, getMyDeliberationVotes, type DeliberationVote } from '../api/deliberation'
import { ScoresTable, type ScoreLine } from './ScoresTable'
import { Tabs } from './Tabs'
import { WordCloud } from './WordCloud'
import { HighlightedText } from './HighlightedText'
import { useKeywords } from '../lib/useKeywords'
import type { WordFrequency } from '../lib/wordCloud'
import { ownReviews } from '../lib/ownReviews'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { adjustedScoresQuery, applicationsQuery, deliberationDetailQuery, groupNotesQuery, referralsQuery } from '../lib/queries'

type PanelTab = 'application' | 'scores' | 'notes' | 'referrals'

interface Props {
  application: Application
  users: User[]
  onClose: () => void
}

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
  const isReviewRound = isLiveRound(scorecardStage)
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
  const reviewsLoad = useQuery({
    queryKey: ['reviews', app.id],
    queryFn: () => listReviews(app.id),
  })
  const reviews = reviewsLoad.data
  /**
   * Resume and written responses, for admins, in every round (#167).
   *
   * Both come from the admin-only deliberation detail read, which signs the
   * resume link server-side. It is fetched only while the Application tab is
   * open, which after the Application round is not the tab the panel starts on:
   * walking the roster shouldn't pull every essay. Kept by applicant, so
   * opening someone else starts on their round's own tab.
   */
  const [tabPicked, setTabPicked] = useState<{ appId: string; tab: PanelTab } | null>(null)
  const tab = tabPicked?.appId === app.id ? tabPicked.tab : isReviewRound ? 'scores' : 'application'
  const materialsOpen = isAdmin && tab === 'application'
  const { data: materials, isLoading: materialsLoading, isError: materialsError } = useQuery({
    ...deliberationDetailQuery(app.id),
    enabled: materialsOpen,
    staleTime: MATERIALS_STALE_MS,
    gcTime: MATERIALS_STALE_MS,
  })
  async function openResume(kind: 'resumeUrl' | 'nameBlockedResumeUrl'): Promise<string | null> {
    // Re-checked at the click: the drawer can stay open past the link's hour.
    const detail = await queryClient.fetchQuery({
      ...deliberationDetailQuery(app.id),
      staleTime: MATERIALS_STALE_MS,
      gcTime: MATERIALS_STALE_MS,
    })
    return detail[kind]
  }
  const referralsLoad = useQuery({
    ...referralsQuery(cycle?.id),
    enabled: isApplicationRound && !!cycle,
  })
  const referrals = referralsLoad.data
  // Aggregate note text across the round powers the word cloud (target = this
  // candidate, corpus = everyone else). Admins only.
  // The whole round's note text, for the word cloud's corpus. The most
  // expensive read here and the least applicant-specific, so caching it per
  // round is where most of the saving is.
  const roundNotesLoad = useQuery({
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
    enabled: isAdmin && isReviewRound && !!cycle,
  })
  const roundNotes = roundNotesLoad.data
  const adjustedLoad = useQuery({
    ...adjustedScoresQuery(cycle?.id, scorecardStage),
    enabled: isAdmin && isReviewRound && !!cycle,
  })
  const adjustedFinalRoundLoad = useQuery({
    ...adjustedScoresQuery(cycle?.id, 'final_round'),
    enabled: isAdmin && scorecardStage === 'group_showcase' && !!cycle,
  })
  const adjusted = adjustedLoad.data
  const adjustedFinalRound = adjustedFinalRoundLoad.data

  const [selectedTerm, setSelectedTerm] = useState<WordFrequency | null>(null)

  const nameById = useMemo(() => new Map(users.map((u) => [u.id, u.full_name])), [users])
  const nameFor = (id: string) => nameById.get(id) ?? 'Unknown'

  // Only the signed-in reviewer's own notes, never colleagues'.
  const myReviews = useMemo(() => ownReviews(reviews ?? [], user?.id), [reviews, user?.id])
  const groupNotesLoad = useQuery(groupNotesQuery(app.id, user?.id))
  const groupNotes = groupNotesLoad.data
  const myGroupNote = groupNotes?.notes.find((n) => n.mine)?.text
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
  const { noteTexts, corpus } = useMemo(() => {
    const rows = roundNotes ?? []
    return {
      noteTexts: rows.filter((r) => r.application_id === app.id).map((r) => r.notes),
      corpus: rows.filter((r) => r.application_id !== app.id).map((r) => [r.notes]),
    }
  }, [roundNotes, app.id])
  const keywords = useKeywords(isReviewRound && noteTexts.length > 0 ? noteTexts : null, corpus)

  const [savingVote, setSavingVote] = useState(false)
  const [voteMsg, setVoteMsg] = useState<string | null>(null)

  useEffect(() => {
    setVoteMsg(null)
  }, [app.id])

  // This reviewer's votes for the whole cycle, filtered to one candidate below
  // — so it is per (cycle, reviewer), not per applicant.
  const votesLoad = useQuery<DeliberationVote[]>({
    queryKey: ['my-deliberation-votes', cycle?.id, user?.id],
    queryFn: () => getMyDeliberationVotes(cycle!.id, user!.id),
    enabled: !!cycle && !!user,
  })
  const { data: myVotes, refetch: refetchVotes } = votesLoad
  const voteStage = voteRound(app.stage, cycle?.current_stage ?? app.stage)

  const missing = failedLoads<{ data: unknown; isError: boolean; refetch: () => unknown }>([
    reviewsLoad,
    referralsLoad,
    roundNotesLoad,
    adjustedLoad,
    adjustedFinalRoundLoad,
    groupNotesLoad,
    votesLoad,
  ])

  const existingVote = useMemo(() => {
    const v = (myVotes ?? []).find(
      (vote) => vote.application_id === app.id && vote.stage === voteStage,
    )
    return v?.vote ?? null
  }, [myVotes, app.id, voteStage])

  /** Clicking the vote already cast removes it. */
  async function handleVote(choice: VoteChoice) {
    if (!user || !cycle || savingVote) return
    const vote = choice === existingVote ? null : choice
    setSavingVote(true)
    setVoteMsg(null)
    try {
      await castDeliberationVote({
        applicationId: app.id,
        stage: voteStage,
        vote,
      })
      await refetchVotes()
      // Deliberation's vote counts are cached, not refetched per visit; mark
      // them stale so the next look at that screen includes this vote.
      // Nothing is fetched here unless that screen is open.
      queryClient.invalidateQueries({ queryKey: ['deliberation-vote-tally', cycle.id] })
      setVoteMsg(vote ? `Vote saved: ${VOTE_LABELS[vote]}. Press it again to take it back.` : 'Vote taken back.')
    } catch (err) {
      setVoteMsg(err instanceof Error ? err.message : 'Could not save your vote.')
    } finally {
      setSavingVote(false)
    }
  }

  const canVote = cycle?.current_phase === 'deliberation' && (isAdmin || isVoteOpen(voteStage, cycle.current_stage))
  const firstName = app.full_name.split(' ')[0]
  const nextStage = COHORT_STAGES[COHORT_STAGES.indexOf(voteStage) + 1]
  const line = (part: string, score: AdjustedScore | null): ScoreLine => ({
    part,
    mean: score?.raw_mean,
    adjusted: score?.adjusted_mean,
    adjustment: score?.adjustment,
    reviews: score?.n_reviews ?? 0,
  })

  const heading = (text: string) => <h3 className="text-base font-semibold text-slate-900">{text}</h3>

  const referralsPart = (
    <section>
      <div className="flex items-center justify-between gap-3">
        {isAdmin ? <span className="text-sm text-slate-700">Members who vouch for {firstName}.</span> : heading('Referrals')}
        {cycle && user && referrals && (
          <ReferButton
            app={app}
            cycleId={cycle.id}
            mine={appReferrals.find((r) => r.author_id === user.id)}
            onChanged={() => void referralsLoad.refetch()}
            className="text-sm"
          />
        )}
      </div>
      {appReferrals.length > 0 ? (
        <ul className="divide-y divide-slate-100">
          {appReferrals.map((r) => (
            <li key={r.id} className="py-4">
              <p className="text-base text-slate-900">{r.body}</p>
              <p className="mt-1 text-sm text-slate-600">{r.author_name}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-sm text-slate-600">{referrals ? 'Nobody has referred them yet.' : '–'}</p>
      )}
    </section>
  )

  const notesPart = (
    <section>
      {!isAdmin && heading('Your notes')}
      {myReviews.length > 0 || myGroupNote ? (
        <div className="divide-y divide-slate-100">
          {myReviews.map((review) => {
            const fields = ROUND_CONFIG[review.stage].noteFields
            const notes = fields.filter((field) => review.note_fields[field.id])
            return (
              <div key={review.id} className="py-4">
                {notes.map((field) => (
                  <div key={field.id} className="mb-1.5">
                    {fields.length > 1 && <p className="text-sm font-medium text-slate-700">{field.label}</p>}
                    <p className="text-base whitespace-pre-wrap text-slate-900">
                      <HighlightedText text={review.note_fields[field.id]} terms={selectedTerm?.surfaceForms ?? null} />
                    </p>
                  </div>
                ))}
                <p className="text-sm text-slate-600">
                  {STAGE_LABELS[review.stage]} · you gave{' '}
                  {reviewCategories(review.stage, review.scores)
                    .map((c) => `${c.label} ${review.scores[c.id] ?? '–'}`)
                    .join(', ')}
                </p>
              </div>
            )
          })}
          {myGroupNote && (
            <div className="py-4">
              <p className="text-base whitespace-pre-wrap text-slate-900">{myGroupNote}</p>
              <p className="mt-1.5 text-sm text-slate-600">About the whole of {groupNotes?.group_label}</p>
            </div>
          )}
        </div>
      ) : (
        <p className="mt-2 text-sm text-slate-600">
          {reviews && groupNotes ? `You haven’t written anything about ${firstName} yet.` : '–'}
        </p>
      )}
    </section>
  )

  const applicationPart = materialsLoading ? (
    <Spinner label="Loading their application" />
  ) : materialsError || !materials ? (
    <p className="text-sm text-danger-fg">Could not load their application.</p>
  ) : (
    <dl className="space-y-6">
      {materials.responses.map((response) => (
        <div key={response.prompt_id}>
          <dt className="text-base font-semibold text-slate-900">{response.prompt}</dt>
          <dd className="mt-1 text-base whitespace-pre-line text-slate-700">{response.answer || 'No answer'}</dd>
        </div>
      ))}
      {materials.responses.length === 0 && <p className="text-sm text-slate-600">No written answers.</p>}
      {/* Assigned from the group showcase on, so earlier rounds have no one to name. */}
      {app.assigned_reviewer_ids.length > 0 && (
        <div>
          <dt className="text-base font-semibold text-slate-900">Reviewers</dt>
          <dd className="mt-1 text-base text-slate-700">{app.assigned_reviewer_ids.map(nameFor).join(', ')}</dd>
        </div>
      )}
    </dl>
  )

  const scoresPart = (
    <div className="space-y-6">
      <ScoresTable
        lines={
          scorecardStage === 'group_showcase'
            ? [line('Group Showcase', myScore), line('Final Round interview', myScoreFinalRound)]
            : [line(STAGE_LABELS[scorecardStage], myScore)]
        }
      />
      {keywords.length > 0 && (
        <WordCloud
          title="What graders wrote"
          hint="Words that come up most. Pick one to mark it in your own notes. Everyone’s notes are on Deliberation."
          words={keywords}
          selectedWord={selectedTerm}
          onSelectWord={setSelectedTerm}
        />
      )}
    </div>
  )

  const showNotes = isReviewRound || myReviews.length > 0 || !!myGroupNote
  const tabs: { id: PanelTab; label: string }[] = [{ id: 'application', label: 'Application' }]
  // Scores and everyone's words are other graders' work, so only admins see them.
  if (isReviewRound) tabs.push({ id: 'scores', label: 'Scores' })
  if (showNotes) tabs.push({ id: 'notes', label: 'Your notes' })
  if (isApplicationRound) tabs.push({ id: 'referrals', label: `Referrals${referrals ? ` (${appReferrals.length})` : ''}` })
  const parts = { application: applicationPart, scores: scoresPart, notes: notesPart, referrals: referralsPart }

  return (
    <Drawer label={`${app.full_name} application`} onClose={onClose} className="max-w-xl overflow-y-auto">
      <div className="space-y-6 px-5 py-6 sm:px-7">
        <div>
          <div className="flex items-start gap-4">
            {/* Always clickable: with no headshot the lightbox says so, rather than the click doing nothing */}
            <button
              type="button"
              onClick={() => setHeadshotOpenFor(app.id)}
              className="shrink-0 cursor-zoom-in rounded-full transition hover:ring-2 hover:ring-bruin-300 hover:ring-offset-2"
              title="View headshot"
              aria-label={`View ${app.full_name}'s headshot`}
            >
              <Avatar name={app.full_name} size="lg" headshotUrl={app.headshot_thumb_url} />
            </button>
            <div className="min-w-0 flex-1 text-sm wrap-anywhere text-slate-700">
              <h2 className="text-xl font-semibold text-slate-900">{app.full_name}</h2>
              <p>
                {[app.major, `class of ${app.grad_year}`].filter(Boolean).join(' · ')}
                {' · '}
                {/* The only place a missing GPA is visible to an admin. An import
                    records one it could not read as null rather than refusing the
                    submission, so without this the application looks complete. */}
                {app.gpa === null ? (
                  <span className="font-medium text-warning-fg">GPA not reported</span>
                ) : (
                  `GPA ${app.gpa.toFixed(2)}`
                )}
              </p>
              <p>{app.email}</p>
              {isAdmin && app.phone && <p>{app.phone}</p>}
            </div>
            <button type="button" onClick={onClose} className="-mt-1 -mr-2 rounded-full p-2.5 text-slate-600 hover:bg-slate-100" aria-label="Close">
              <XIcon className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-sm text-slate-600">
            {/* The round is shown to everyone; how they stand is for admins. */}
            {isAdmin && <StatusBadge status={app.status} />}
            <span>
              {roundLabel(app.stage)} · Applied {formatDate(app.submitted_at)}
            </span>
          </div>
          {app.withdrawal_reason && (
            <p className="mt-2 text-sm wrap-anywhere text-slate-700">
              <span className="font-medium text-slate-900">Why they withdrew:</span> {app.withdrawal_reason}
            </p>
          )}
          {app.hear_about && app.hear_about.length > 0 && (
            <p className="mt-1 text-sm text-slate-600">
              Heard about TBG from {app.hear_about.map((h) => HEAR_ABOUT_LABELS[h] ?? h).join(', ')}
            </p>
          )}

          {isAdmin && (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {materials && !materials.resumeUrl ? (
                <p className="text-sm text-slate-600">No resume on file.</p>
              ) : (
                <DeliberationResumePanel key={app.id} candidateName={app.full_name} onOpen={() => openResume('resumeUrl')} />
              )}
              {materials?.nameBlockedResumeUrl && (
                <DeliberationResumePanel
                  key={`${app.id}-blocked`}
                  candidateName={app.full_name}
                  onOpen={() => openResume('nameBlockedResumeUrl')}
                  title="Name-blocked resume"
                />
              )}
            </div>
          )}
        </div>

        {missing.length > 0 && (
          <LoadWarning onRetry={() => missing.forEach((load) => void load.refetch())}>
            Some of this candidate’s details didn’t load.
          </LoadWarning>
        )}

        {canVote && (
          <section>
            {heading(
              nextStage && nextStage !== 'decision'
                ? `Should ${firstName} move on to ${roundLabel(nextStage)}?`
                : `Should ${firstName} join TBG?`,
            )}
            <div className="mt-3 grid grid-cols-2 gap-3">
              {(['yes', 'no'] as const).map((choice) => (
                <button
                  key={choice}
                  type="button"
                  disabled={savingVote || !myVotes}
                  aria-pressed={existingVote === choice}
                  onClick={() => handleVote(choice)}
                  className={`h-14 cursor-pointer rounded-xl border text-base font-semibold disabled:cursor-default disabled:opacity-50 ${
                    existingVote === choice
                      ? 'border-selected bg-selected text-white'
                      : 'border-slate-400 bg-field text-slate-900 hover:bg-bruin-50'
                  }`}
                >
                  {VOTE_LABELS[choice]}
                </button>
              ))}
            </div>
            <p role="status" className="mt-2 text-sm text-slate-600">
              {voteMsg ??
                (!myVotes
                  ? 'Loading your vote…'
                  : existingVote
                    ? `You voted ${existingVote}. Press it again to take your vote back.`
                    : 'You haven’t voted yet.')}
            </p>
          </section>
        )}

        {isAdmin ? (
          <>
            <Tabs label="About them" tabs={tabs} value={tab} onChange={(id) => setTabPicked({ appId: app.id, tab: id })} />
            {parts[tab]}
          </>
        ) : (
          <>
            {isApplicationRound && referralsPart}
            {showNotes && notesPart}
          </>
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
