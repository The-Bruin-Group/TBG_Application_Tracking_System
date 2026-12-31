import type {
  DeliberationCandidate,
  DeliberationCandidateDetail,
} from '../../api/deliberation'
import type { GradeCohort, Stage } from '../../types'
import { GRADE_COHORT_LABELS, ROUND_CONFIG, roundLabel, STAGE_LABELS, reviewCategories } from '../../types'
import type { Keywords } from '../../lib/useKeywords'
import type { WordFrequency } from '../../lib/wordCloud'
import { WordCloud } from '../WordCloud'
import { HighlightedText } from '../HighlightedText'
import { yesPercent, type VoteTally } from '../../lib/deliberationVotes'
import type { DeliberationNote } from '../../lib/deliberationNotes'
import { Avatar, Button, Card, EmptyState, LoadError, Spinner, Tag, formatDate, linkClass } from '../ui'
import { FlagIcon } from '../icons'
import { DeliberationGroupNotes } from './DeliberationGroupNotes'
import { DeliberationResumePanel, showsResume } from './DeliberationResumePanel'

export type DeliberationReview = DeliberationCandidateDetail['reviews'][number]

export interface CandidateAdjustedSummary {
  raw_mean: number | null
  adjusted_mean: number | null
  n_reviews: number
}

/** The room's Yes and No votes. Says it is loading until they are, so a failed read never looks like zero votes. */
function VoteCard({ tally }: { tally: VoteTally | null }) {
  const total = tally ? tally.yes + tally.no : 0
  return (
    <Card className="px-7 py-6">
      <h3 className="text-base font-semibold text-slate-900">Vote</h3>
      {!tally ? (
        <p className="mt-1 text-sm text-slate-600">Votes aren’t loaded yet.</p>
      ) : total === 0 ? (
        <p className="mt-1 text-sm text-slate-600">Nobody has voted yet.</p>
      ) : (
        <>
          <div role="img" aria-label={`${tally.yes} yes, ${tally.no} no`} className="mt-3 flex h-3 gap-[3px] overflow-hidden rounded-full">
            {tally.yes > 0 && <span className="bg-selected" style={{ flex: tally.yes }} />}
            {tally.no > 0 && <span className="bg-slate-400" style={{ flex: tally.no }} />}
          </div>
          <p className="mt-2.5 text-sm text-slate-700">
            <span className="font-semibold text-slate-900">{tally.yes} yes</span>, {tally.no} no. {yesPercent(tally)} yes from{' '}
            {total} vote{total === 1 ? '' : 's'}.
          </p>
        </>
      )}
    </Card>
  )
}

/** One line of the Scores table; dashes for a part nobody has graded. */
interface ScoreLine {
  part: string
  mean: number | null | undefined
  adjusted: number | null | undefined
  reviews: number
}

function ScoresCard({ lines }: { lines: ScoreLine[] }) {
  const cell = 'tabular px-3 py-3 text-right'
  return (
    <Card className="overflow-x-auto pt-5 pb-2">
      <h3 className="px-7 text-base font-semibold text-slate-900">Scores</h3>
      <table className="mt-1 w-full text-left text-sm text-slate-700">
        <thead className="border-b border-slate-200 text-slate-600">
          <tr>
            <th className="py-3 pr-3 pl-7 font-medium">Part</th>
            <th className="px-3 py-3 text-right font-medium">Average</th>
            <th className="px-3 py-3 text-right font-medium" title="Evened out for graders who score high or low">
              Adjusted
            </th>
            <th className="py-3 pr-7 pl-3 text-right font-medium">Reviews</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {lines.map(({ part, mean, adjusted, reviews }) => (
            <tr key={part}>
              <td className="py-3 pr-3 pl-7">{part}</td>
              <td className={`${cell} font-semibold text-slate-900`}>{mean?.toFixed(2) ?? '–'}</td>
              <td className={cell}>{(mean != null && adjusted?.toFixed(2)) || '–'}</td>
              <td className={`${cell} pr-7`}>{reviews || '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  )
}

/** The Application round is ranked by comparisons, not graded. */
function ComparisonCard({ ranking }: { ranking: DeliberationCandidate['ranking'] }) {
  const figures = [
    ['Strength', ranking && (ranking.score * 100).toFixed(1)],
    ['Won', ranking && `${ranking.wins} of ${ranking.wins + ranking.losses}`],
    ['Comparisons', ranking?.comparison_count],
  ]
  return (
    <Card className="px-7 py-6">
      <h3 className="text-base font-semibold text-slate-900">Resume comparisons</h3>
      <dl className="mt-3 grid grid-cols-3 gap-3">
        {figures.map(([label, value]) => (
          <div key={label} className="flex flex-col-reverse">
            <dt className="text-sm text-slate-600">{label}</dt>
            <dd className="tabular text-xl font-semibold text-slate-900">{value ?? '–'}</dd>
          </div>
        ))}
      </dl>
    </Card>
  )
}

/** A named reviewer's scores and notes, where the Application round was graded by hand. */
function ReviewerCard({ review }: { review: DeliberationReview }) {
  const stage = review.stage as Stage
  return (
    <Card className="px-7 py-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Avatar name={review.reviewer_name ?? 'R'} size="sm" />
        <h3 className="flex-1 text-sm font-semibold text-slate-900">{review.reviewer_name}</h3>
        {review.submitted_at ? (
          <span className="text-sm text-slate-600">Submitted {formatDate(review.submitted_at)}</span>
        ) : (
          <Tag tone="warn">Draft</Tag>
        )}
      </div>
      <p className="mt-2 text-sm text-slate-700">
        {reviewCategories(stage, review.scores)
          .map((cat) => `${cat.label}: ${review.scores[cat.id] ?? '–'}`)
          .join(' · ')}
      </p>
      {ROUND_CONFIG[stage]?.noteFields.map(
        (field) =>
          review.note_fields[field.id] && (
            <div key={field.id} className="mt-3">
              <h4 className="text-sm font-medium text-slate-700">{field.label}</h4>
              <p className="mt-1 text-base whitespace-pre-wrap text-slate-900">{review.note_fields[field.id]}</p>
            </div>
          ),
      )}
    </Card>
  )
}

function NotesList({
  title,
  all,
  shown,
  loading,
  term,
  onClearTerm,
}: {
  title: string
  all: DeliberationNote[]
  /** `all` narrowed by the picked word. */
  shown: DeliberationNote[]
  loading: boolean
  term: WordFrequency | null
  onClearTerm: () => void
}) {
  return (
    <section>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="text-sm font-semibold text-slate-900">{title}</h4>
        {all.length > 0 && (
          <span className="tabular text-sm text-slate-600">
            {term
              ? `${shown.length} of ${all.length} with “${term.word}”`
              : `${all.length} note${all.length === 1 ? '' : 's'}`}
          </span>
        )}
      </div>
      {loading ? (
        <Spinner label="Loading notes" />
      ) : shown.length > 0 ? (
        <div className="divide-y divide-slate-100">
          {shown.map((note) => (
            <p key={note.id} className="py-3 text-base whitespace-pre-wrap text-slate-900">
              <HighlightedText text={note.text} terms={term?.surfaceForms ?? null} />
            </p>
          ))}
        </div>
      ) : (
        <p className="mt-1 text-sm text-slate-600">
          {term ? `No notes with “${term.word}”. ` : 'No notes yet.'}
          {term && (
            <button type="button" onClick={onClearTerm} className={linkClass}>
              Show every note
            </button>
          )}
        </p>
      )}
    </section>
  )
}

export function DeliberationDossier({
  activeCandidate,
  isMakeup,
  currentStage,
  nextCohortStage,
  isFinalStage,
  votesByApp,
  adjustedByApp,
  adjustedFinalRoundByApp,
  adjustedCoffeeByApp,
  activeDetail,
  detailLoading,
  detailFailed,
  onRetryDetail,
  onOpenResume,
  candidateKeywords,
  selectedTerm,
  onSelectTerm,
  stageReviews,
  notes,
  displayedNotes,
  onAdvanceSingle,
  onRejectSingle,
  onResetSingle,
  onToggleFlag,
  busy,
}: {
  activeCandidate: DeliberationCandidate | null
  /** Seated in a make-up group this round (#175). */
  isMakeup: boolean
  currentStage: Stage
  nextCohortStage: Stage | null
  isFinalStage: boolean
  /** null until the votes have loaded. */
  votesByApp: Map<string, VoteTally> | null
  adjustedByApp: Map<string, CandidateAdjustedSummary>
  adjustedFinalRoundByApp: Map<string, CandidateAdjustedSummary>
  /** How they did in Coffee Chat, shown while deciding the Showcase & Final Round. */
  adjustedCoffeeByApp: Map<string, CandidateAdjustedSummary>
  activeDetail: DeliberationCandidateDetail | null
  detailLoading: boolean
  detailFailed: boolean
  onRetryDetail: () => void
  /**
   * Resolves to a resume URL that is good to load right now. The page owns this
   * because it owns the detail cache, and so knows when a signed URL it handed
   * out an hour ago needs reissuing.
   */
  onOpenResume: () => Promise<string | null>
  candidateKeywords: Keywords
  selectedTerm: WordFrequency | null
  onSelectTerm: (term: WordFrequency | null) => void
  /** Every review this round — the Application stage's reviewer cards still read these. */
  stageReviews: DeliberationReview[]
  /** This round's member notes, anonymous; see deliberationNotes(). */
  notes: DeliberationNote[]
  /** `notes` narrowed by the selected word-cloud keyword. */
  displayedNotes: DeliberationNote[]
  onAdvanceSingle: (id: string) => void
  onRejectSingle: (id: string) => void
  onResetSingle: (id: string) => void
  /** Flag or unflag the candidate for this round (#165). */
  onToggleFlag: (id: string, flagged: boolean) => void
  busy: boolean
}) {
  if (!activeCandidate) {
    return (
      <Card>
        <EmptyState title="Pick someone" hint="Choose a person from the list to see their scores and what graders wrote." />
      </Card>
    )
  }

  const { application: app } = activeCandidate
  const votes = votesByApp && (votesByApp.get(app.id) ?? { yes: 0, no: 0 })
  const line = (part: string, adj: CandidateAdjustedSummary | undefined): ScoreLine => ({
    part,
    mean: adj?.raw_mean,
    adjusted: adj?.adjusted_mean,
    reviews: adj?.n_reviews ?? 0,
  })
  const roundAdj = adjustedByApp.get(app.id)
  const lines: ScoreLine[] =
    currentStage === 'group_showcase'
      ? [
          line('Group Showcase', roundAdj),
          line('Final Round interview', adjustedFinalRoundByApp.get(app.id)),
          line('Coffee Chat', adjustedCoffeeByApp.get(app.id)),
        ]
      : [
          {
            part: STAGE_LABELS[currentStage],
            mean: roundAdj?.raw_mean ?? activeCandidate.meanScore,
            adjusted: roundAdj?.adjusted_mean,
            reviews: roundAdj?.n_reviews ?? activeCandidate.reviewsCount,
          },
        ]

  /** One part's notes, or the round's when no part is named. */
  const notesProps = (stage?: Stage) => ({
    all: notes.filter((n) => !stage || n.stage === stage),
    shown: displayedNotes.filter((n) => !stage || n.stage === stage),
    loading: !activeDetail && detailLoading,
    term: selectedTerm,
    onClearTerm: () => onSelectTerm(null),
  })

  return (
    <div className="space-y-6 xl:h-full xl:overflow-y-auto">
      <Card className="z-10 px-7 py-6 xl:sticky xl:top-0 xl:shadow-md">
        <div className="flex items-center gap-4">
          <Avatar name={app.full_name} size="lg" headshotUrl={app.headshot_thumb_url} />
          <div className="min-w-0 text-sm text-slate-700">
            <h2 className="flex flex-wrap items-center gap-2 text-xl font-semibold text-slate-900">
              {app.full_name}
              {isMakeup && <Tag>Make-up</Tag>}
            </h2>
            <p>
              {[GRADE_COHORT_LABELS[app.cohort as GradeCohort], app.major, `class of ${app.grad_year}`]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <p className="break-all">{app.email}</p>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button onClick={() => onAdvanceSingle(app.id)} disabled={busy}>
            {isFinalStage ? 'Accept into TBG' : `Advance to ${roundLabel(nextCohortStage ?? 'decision')}`}
          </Button>
          <Button variant="dangerOutline" onClick={() => onRejectSingle(app.id)} disabled={busy}>
            Reject
          </Button>
          <Button
            variant="ghost"
            onClick={() => onToggleFlag(app.id, !activeCandidate.flagged)}
            disabled={busy}
            aria-pressed={!!activeCandidate.flagged}
            title={activeCandidate.flagged ? "Clear this round's flag" : 'Flag for the room to revisit'}
          >
            {activeCandidate.flagged ? (
              <>
                <FlagIcon /> Flagged
              </>
            ) : (
              'Flag'
            )}
          </Button>
          <Button variant="ghost" onClick={() => onResetSingle(app.id)} disabled={busy}>
            Reset
          </Button>
          {showsResume(currentStage, activeDetail?.resumeUrl) && (
            <DeliberationResumePanel key={app.id} candidateName={app.full_name} onOpen={onOpenResume} />
          )}
        </div>
      </Card>

      {currentStage === 'application' ? <ComparisonCard ranking={activeCandidate.ranking} /> : <ScoresCard lines={lines} />}
      <VoteCard tally={votes} />
      {currentStage === 'application' && activeDetail && stageReviews.map((r) => <ReviewerCard key={r.id} review={r} />)}

      {detailFailed ? (
        <Card>
          <LoadError
            title={currentStage === 'application' ? "Couldn't load their application" : "Couldn't load what graders wrote"}
            onRetry={onRetryDetail}
          />
        </Card>
      ) : currentStage === 'application' ? (
        <Card className="px-7 py-6">
          <h3 className="text-base font-semibold text-slate-900">Written answers</h3>
          {!activeDetail && detailLoading ? (
            <Spinner label="Loading answers" />
          ) : activeDetail && activeDetail.responses.length > 0 ? (
            <div className="divide-y divide-slate-100">
              {activeDetail.responses.map((resp, i) => (
                <div key={resp.prompt_id || i} className="py-4">
                  <h4 className="text-sm font-medium text-slate-700">{resp.prompt}</h4>
                  <p className="mt-1.5 text-base whitespace-pre-wrap text-slate-900">
                    {resp.answer || <span className="text-slate-600">No answer</span>}
                  </p>
                </div>
              ))}
            </div>
          ) : (
            <p className="mt-1 text-sm text-slate-600">No answers on file.</p>
          )}
        </Card>
      ) : (
        <Card className="space-y-6 px-7 py-6">
          <WordCloud
            title="What graders wrote"
            hint="Words that come up most. Pick one to find it in the notes."
            words={candidateKeywords}
            selectedWord={selectedTerm}
            onSelectWord={onSelectTerm}
          />
          {/* Notes only, never who wrote them or how they scored (deliberationNotes). */}
          {currentStage === 'group_showcase' ? (
            <>
              <NotesList title="Showcase" {...notesProps('group_showcase')} />
              <DeliberationGroupNotes applicationId={app.id} />
              <NotesList title="Final Round interview" {...notesProps('final_round')} />
            </>
          ) : (
            <NotesList title={STAGE_LABELS[currentStage]} {...notesProps()} />
          )}
        </Card>
      )}
    </div>
  )
}
