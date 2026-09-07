import type {
  DeliberationCandidate,
  DeliberationCandidateDetail,
} from '../../api/deliberation'
import type { Stage } from '../../types'
import { ROUND_CONFIG, STAGE_LABELS } from '../../types'
import type { WordFrequency } from '../../lib/wordCloud'
import { WordCloud } from '../WordCloud'
import { Avatar, Button, Card, EmptyState, RatingStars, Spinner, formatDate } from '../ui'
import { CheckIcon, XIcon } from '../icons'

export type DeliberationReview = DeliberationCandidateDetail['reviews'][number]

export interface CandidateAdjustedSummary {
  raw_mean: number | null
  adjusted_mean: number | null
  n_reviews: number
  low_score?: number | null
  high_score?: number | null
}

export function HighlightedText({ text, terms }: { text: string; terms: string[] | null }) {
  if (!terms || terms.length === 0 || !text) return <>{text}</>
  // Match any surface form; longest first so phrases win over their component words.
  const lookup = new Set(terms.map((t) => t.toLowerCase()))
  const escaped = [...terms]
    .sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')
  const regex = new RegExp(`(${escaped})`, 'gi')
  const parts = text.split(regex)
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

export function DeliberationDossier({
  activeCandidate,
  currentStage,
  nextCohortStage,
  isFinalStage,
  delibByApp,
  adjustedByApp,
  adjustedFinalRoundByApp,
  activeDetail,
  detailLoading,
  candidateKeywords,
  selectedTerm,
  onSelectTerm,
  stageReviews,
  displayedReviews,
  onAdvanceSingle,
  onRejectSingle,
  onResetSingle,
  busy,
}: {
  activeCandidate: DeliberationCandidate | null
  currentStage: Stage
  nextCohortStage: Stage | null
  isFinalStage: boolean
  delibByApp: Map<string, CandidateAdjustedSummary>
  adjustedByApp: Map<string, CandidateAdjustedSummary>
  adjustedFinalRoundByApp?: Map<string, CandidateAdjustedSummary>
  activeDetail: DeliberationCandidateDetail | null
  detailLoading: boolean
  candidateKeywords: WordFrequency[]
  selectedTerm: WordFrequency | null
  onSelectTerm: (term: WordFrequency | null) => void
  stageReviews: DeliberationReview[]
  displayedReviews: DeliberationReview[]
  onAdvanceSingle: (id: string) => void
  onRejectSingle: (id: string) => void
  onResetSingle: (id: string) => void
  busy: boolean
}) {
  return (
    <Card className="flex h-full flex-col overflow-hidden">
      {activeCandidate ? (
        <div className="flex h-full flex-col overflow-y-auto">
          {/* Dossier Header */}
          <div className="sticky top-0 z-10 border-b border-slate-200 bg-white px-5 py-3.5 shadow-xs">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <Avatar
                  name={activeCandidate.application.full_name}
                  size="md"
                  headshotUrl={activeCandidate.application.headshot_url}
                />
                <div>
                  <h2 className="font-display text-xl font-bold text-bruin-900">
                    {activeCandidate.application.full_name}
                  </h2>
                  <p className="text-xs text-slate-500">
                    {[
                      activeCandidate.application.major,
                      `Class of ${activeCandidate.application.grad_year}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  <p className="text-xs text-slate-400">{activeCandidate.application.email}</p>
                </div>
              </div>

              {/* Decision Controls */}
              <div className="flex items-center gap-2">
                <Button
                  variant="gold"
                  size="sm"
                  onClick={() => onAdvanceSingle(activeCandidate.application.id)}
                  disabled={busy}
                >
                  {isFinalStage ? (
                    <>
                      <CheckIcon /> Accept into TBG
                    </>
                  ) : (
                    `Advance to ${STAGE_LABELS[nextCohortStage ?? 'decision']}`
                  )}
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => onRejectSingle(activeCandidate.application.id)}
                  disabled={busy}
                >
                  <XIcon /> Reject
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onResetSingle(activeCandidate.application.id)}
                  disabled={busy}
                >
                  Reset
                </Button>
              </div>
            </div>
          </div>

          {/* Dossier Content Body */}
          <div className="space-y-5 p-5">
            {/* 1. Evaluation & Consensus Summary */}
            <section>
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                Review feedback
              </h3>

              {currentStage === 'application' ? (
                <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-4">
                  {/* Section 1: Application Review (Pairwise Comparisons) */}
                  <div>
                    <div className="text-xs font-bold uppercase tracking-wider text-slate-600 mb-2">
                      Application Review (Pairwise Comparisons)
                    </div>
                    {activeCandidate.ranking ? (
                      <div className="grid grid-cols-3 gap-3">
                        <div>
                          <div className="tabular text-2xl font-bold text-bruin-900">
                            {(activeCandidate.ranking.score * 100).toFixed(1)}
                          </div>
                          <div className="text-[11px] font-semibold text-slate-500 uppercase">
                            BT Strength
                          </div>
                        </div>
                        <div>
                          <div className="tabular text-2xl font-bold text-slate-800">
                            {activeCandidate.ranking.wins} - {activeCandidate.ranking.losses}
                          </div>
                          <div className="text-[11px] font-semibold text-slate-500 uppercase">
                            Win - Loss Record
                          </div>
                        </div>
                        <div>
                          <div className="tabular text-2xl font-bold text-slate-800">
                            {activeCandidate.ranking.comparison_count}
                          </div>
                          <div className="text-[11px] font-semibold text-slate-500 uppercase">
                            Comparisons
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="grid grid-cols-3 gap-3">
                        <div>
                          <div className="tabular text-2xl font-bold text-slate-400">N/A</div>
                          <div className="text-[11px] font-semibold text-slate-400 uppercase">
                            BT Strength
                          </div>
                        </div>
                        <div>
                          <div className="tabular text-2xl font-bold text-slate-400">N/A</div>
                          <div className="text-[11px] font-semibold text-slate-400 uppercase">
                            Win - Loss Record
                          </div>
                        </div>
                        <div>
                          <div className="tabular text-2xl font-bold text-slate-400">N/A</div>
                          <div className="text-[11px] font-semibold text-slate-400 uppercase">
                            Comparisons
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Gray dividing line */}
                  <div className="border-t border-slate-200 pt-3">
                    <div className="text-xs font-bold uppercase tracking-wider text-bruin-800 mb-2">
                      Deliberation vote
                    </div>
                    {(() => {
                      const voteData = delibByApp.get(activeCandidate.application.id)
                      const hasMean = voteData?.raw_mean !== null && voteData?.raw_mean !== undefined
                      const hasAdj = hasMean && voteData?.adjusted_mean !== null && voteData?.adjusted_mean !== undefined
                      const hasCount = voteData && voteData.n_reviews > 0
                      return (
                        <div className="grid grid-cols-3 gap-3">
                          <div>
                            <div className="flex items-center gap-2">
                              <span
                                className={`tabular text-2xl font-bold ${
                                  hasMean ? 'text-success' : 'text-slate-400'
                                }`}
                              >
                                {hasMean ? voteData.raw_mean!.toFixed(2) : 'N/A'}
                              </span>
                              {hasMean && <RatingStars value={voteData.raw_mean!} />}
                            </div>
                            <div className={`text-[11px] font-semibold uppercase ${hasMean ? 'text-slate-500' : 'text-slate-400'}`}>
                              Consensus mean
                            </div>
                          </div>
                          <div>
                            <div
                              className={`tabular text-2xl font-bold ${
                                hasAdj ? 'text-bruin-800' : 'text-slate-400'
                              }`}
                            >
                              {hasAdj ? voteData.adjusted_mean!.toFixed(2) : 'N/A'}
                            </div>
                            <div className={`text-[11px] font-semibold uppercase ${hasAdj ? 'text-slate-500' : 'text-slate-400'}`}>
                              Bias-Adjusted
                            </div>
                          </div>
                          <div>
                            <div
                              className={`tabular text-xl font-semibold ${
                                hasCount ? 'text-slate-800' : 'text-slate-400'
                              }`}
                            >
                              {hasCount ? `${voteData.n_reviews} completed` : 'N/A'}
                            </div>
                            <div className={`text-[11px] font-semibold uppercase ${hasCount ? 'text-slate-500' : 'text-slate-400'}`}>
                              Votes cast
                            </div>
                          </div>
                        </div>
                      )
                    })()}
                  </div>
                </div>
              ) : (() => {
                const roundAdj = adjustedByApp.get(activeCandidate.application.id)
                const roundMean = roundAdj?.raw_mean ?? (currentStage !== 'group_showcase' ? activeCandidate.meanScore : null)
                const roundCount = roundAdj?.n_reviews ?? (currentStage !== 'group_showcase' ? activeCandidate.reviewsCount : 0)
                const hasRoundMean = roundMean !== null && roundMean !== undefined
                const hasRoundAdj = hasRoundMean && roundAdj?.adjusted_mean !== null && roundAdj?.adjusted_mean !== undefined
                const hasRoundCount = roundCount > 0

                const finalRoundAdj = adjustedFinalRoundByApp?.get(activeCandidate.application.id)
                const finalRoundMean = finalRoundAdj?.raw_mean
                const finalRoundCount = finalRoundAdj?.n_reviews ?? 0
                const hasFinalRoundMean = finalRoundMean !== null && finalRoundMean !== undefined
                const hasFinalRoundAdj = hasFinalRoundMean && finalRoundAdj?.adjusted_mean !== null && finalRoundAdj?.adjusted_mean !== undefined
                const hasFinalRoundCount = finalRoundCount > 0

                const voteData = delibByApp.get(activeCandidate.application.id)
                const hasVoteMean = voteData?.raw_mean !== null && voteData?.raw_mean !== undefined
                const hasVoteAdj = hasVoteMean && voteData?.adjusted_mean !== null && voteData?.adjusted_mean !== undefined
                const hasVoteCount = voteData && voteData.n_reviews > 0

                return (
                  <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-4">
                    {/* Section 1: Round Grading */}
                    <div>
                      <div className="text-xs font-bold uppercase tracking-wider text-slate-600 mb-2">
                        {currentStage === 'group_showcase' ? 'Group Showcase Grading' : `${STAGE_LABELS[currentStage]} Grading`}
                      </div>
                      <div className="grid grid-cols-3 gap-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <span
                              className={`tabular text-2xl font-bold ${
                                hasRoundMean ? 'text-success' : 'text-slate-400'
                              }`}
                            >
                              {hasRoundMean ? roundMean.toFixed(2) : 'N/A'}
                            </span>
                            {hasRoundMean && <RatingStars value={roundMean} />}
                          </div>
                          <div className={`text-[11px] font-semibold uppercase ${hasRoundMean ? 'text-slate-500' : 'text-slate-400'}`}>
                            Consensus mean
                          </div>
                        </div>
                        <div>
                          <div
                            className={`tabular text-2xl font-bold ${
                              hasRoundAdj ? 'text-bruin-800' : 'text-slate-400'
                            }`}
                          >
                            {hasRoundAdj ? roundAdj.adjusted_mean!.toFixed(2) : 'N/A'}
                          </div>
                          <div className={`text-[11px] font-semibold uppercase ${hasRoundAdj ? 'text-slate-500' : 'text-slate-400'}`}>
                            Bias-Adjusted
                          </div>
                        </div>
                        <div>
                          <div
                            className={`tabular text-xl font-semibold ${
                              hasRoundCount ? 'text-slate-800' : 'text-slate-400'
                            }`}
                          >
                            {hasRoundCount ? `${roundCount} completed` : 'N/A'}
                          </div>
                          <div className={`text-[11px] font-semibold uppercase ${hasRoundCount ? 'text-slate-500' : 'text-slate-400'}`}>
                            Reviews submitted
                          </div>
                        </div>
                      </div>
                    </div>

                    {currentStage === 'group_showcase' && (
                      <div className="border-t border-slate-200 pt-3">
                        <div className="text-xs font-bold uppercase tracking-wider text-slate-600 mb-2">
                          Final Round Grading
                        </div>
                        <div className="grid grid-cols-3 gap-3">
                          <div>
                            <div className="flex items-center gap-2">
                              <span
                                className={`tabular text-2xl font-bold ${
                                  hasFinalRoundMean ? 'text-success' : 'text-slate-400'
                                }`}
                              >
                                {hasFinalRoundMean ? finalRoundMean.toFixed(2) : 'N/A'}
                              </span>
                              {hasFinalRoundMean && <RatingStars value={finalRoundMean} />}
                            </div>
                            <div className={`text-[11px] font-semibold uppercase ${hasFinalRoundMean ? 'text-slate-500' : 'text-slate-400'}`}>
                              Consensus mean
                            </div>
                          </div>
                          <div>
                            <div
                              className={`tabular text-2xl font-bold ${
                                hasFinalRoundAdj ? 'text-bruin-800' : 'text-slate-400'
                              }`}
                            >
                              {hasFinalRoundAdj ? finalRoundAdj.adjusted_mean!.toFixed(2) : 'N/A'}
                            </div>
                            <div className={`text-[11px] font-semibold uppercase ${hasFinalRoundAdj ? 'text-slate-500' : 'text-slate-400'}`}>
                              Bias-Adjusted
                            </div>
                          </div>
                          <div>
                            <div
                              className={`tabular text-xl font-semibold ${
                                hasFinalRoundCount ? 'text-slate-800' : 'text-slate-400'
                              }`}
                            >
                              {hasFinalRoundCount ? `${finalRoundCount} completed` : 'N/A'}
                            </div>
                            <div className={`text-[11px] font-semibold uppercase ${hasFinalRoundCount ? 'text-slate-500' : 'text-slate-400'}`}>
                              Reviews submitted
                            </div>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Gray dividing line */}
                    <div className="border-t border-slate-200 pt-3">
                      {/* Section 2: Deliberation vote */}
                      <div className="text-xs font-bold uppercase tracking-wider text-bruin-800 mb-2">
                        Deliberation vote
                      </div>
                      <div className="grid grid-cols-3 gap-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <span
                              className={`tabular text-2xl font-bold ${
                                hasVoteMean ? 'text-success' : 'text-slate-400'
                              }`}
                            >
                              {hasVoteMean ? voteData.raw_mean!.toFixed(2) : 'N/A'}
                            </span>
                            {hasVoteMean && <RatingStars value={voteData.raw_mean!} />}
                          </div>
                          <div className={`text-[11px] font-semibold uppercase ${hasVoteMean ? 'text-slate-500' : 'text-slate-400'}`}>
                            Consensus mean
                          </div>
                        </div>
                        <div>
                          <div
                            className={`tabular text-2xl font-bold ${
                              hasVoteAdj ? 'text-bruin-800' : 'text-slate-400'
                            }`}
                          >
                            {hasVoteAdj ? voteData.adjusted_mean!.toFixed(2) : 'N/A'}
                          </div>
                          <div className={`text-[11px] font-semibold uppercase ${hasVoteAdj ? 'text-slate-500' : 'text-slate-400'}`}>
                            Bias-Adjusted
                          </div>
                        </div>
                        <div>
                          <div
                            className={`tabular text-xl font-semibold ${
                              hasVoteCount ? 'text-slate-800' : 'text-slate-400'
                            }`}
                          >
                            {hasVoteCount ? `${voteData.n_reviews} completed` : 'N/A'}
                          </div>
                          <div className={`text-[11px] font-semibold uppercase ${hasVoteCount ? 'text-slate-500' : 'text-slate-400'}`}>
                            Votes cast
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                )
              })()}

              {/* Application-Stage Reviewer Feedback Cards */}
              {currentStage === 'application' && activeDetail && stageReviews.length > 0 && (
                <div className="mt-4 space-y-3">
                  {stageReviews.map((rev) => (
                    <div
                      key={rev.id}
                      className="rounded-lg border border-slate-200 bg-white p-4 shadow-2xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                        <div className="flex items-center gap-2">
                          <Avatar name={rev.reviewer_name ?? 'R'} size="sm" />
                          <span className="font-semibold text-sm text-slate-800">
                            {rev.reviewer_name}
                          </span>
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                            {STAGE_LABELS[rev.stage as Stage]}
                          </span>
                        </div>
                        {rev.submitted_at ? (
                          <span className="text-xs text-slate-400">
                            Submitted {formatDate(rev.submitted_at)}
                          </span>
                        ) : (
                          <span className="rounded bg-warning-bg px-1.5 py-0.5 text-[11px] font-medium text-warning-fg">
                            Draft
                          </span>
                        )}
                      </div>

                      {/* Category Scores */}
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {ROUND_CONFIG[rev.stage as Stage]?.categories.map((cat) => (
                          <span
                            key={cat.id}
                            className="rounded bg-bruin-50 px-2 py-0.5 text-xs font-semibold text-bruin-800"
                          >
                            {cat.label}: {rev.scores[cat.id] ?? '—'}
                          </span>
                        ))}
                      </div>

                      {/* Qualitative Notes */}
                      {ROUND_CONFIG[rev.stage as Stage]?.noteFields.map((field) => {
                        const text = rev.note_fields[field.id]
                        if (!text) return null
                        return (
                          <div key={field.id} className="mt-2.5 rounded bg-slate-50 p-2.5">
                            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                              {field.label}
                            </div>
                            <p className="mt-1 text-xs text-slate-700 leading-relaxed whitespace-pre-wrap">
                              {text}
                            </p>
                          </div>
                        )
                      })}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* 2. Stage-Specific Lower Panel: Written Responses (Application) vs Word Cloud & Member Notes (Coffee Chats & Beyond) */}
            {currentStage === 'application' ? (
              <section className="border-t border-slate-200 pt-5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  Essay responses
                </h3>
                {!activeDetail && detailLoading ? (
                  <div className="mt-3 flex items-center gap-2 text-xs text-slate-400">
                    <Spinner label="Loading responses" />
                  </div>
                ) : activeDetail && activeDetail.responses.length > 0 ? (
                  <div className="mt-3 space-y-4">
                    {activeDetail.responses.map((resp, i) => (
                      <div key={resp.prompt_id || i} className="rounded-lg border border-slate-200 bg-white p-4">
                        <h4 className="font-semibold text-xs text-slate-700">
                          {resp.prompt}
                        </h4>
                        <p className="mt-2 text-xs text-slate-800 leading-relaxed whitespace-pre-wrap">
                          {resp.answer || <span className="italic text-slate-400">No response provided</span>}
                        </p>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="mt-2 text-xs text-slate-500 italic">No responses recorded.</p>
                )}
              </section>
            ) : (
              <section className="border-t border-slate-200 pt-5 space-y-5">
                {/* Word Cloud of Member Notes */}
                <WordCloud
                  words={candidateKeywords}
                  selectedWord={selectedTerm}
                  onSelectWord={onSelectTerm}
                />

                {/* Member Notes & Feedback for this Stage */}
                {(() => {
                  const renderNotesSection = (title: string, reviews: DeliberationReview[], totalStageReviews: number) => (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                          {title}
                        </h3>
                        {totalStageReviews > 0 && (
                          <span className="text-xs text-slate-500 tabular">
                            {reviews.length} of {totalStageReviews} review{totalStageReviews === 1 ? '' : 's'}
                            {selectedTerm ? ` matching "${selectedTerm.word}"` : ''}
                          </span>
                        )}
                      </div>

                      {!activeDetail && detailLoading ? (
                        <div className="py-6">
                          <Spinner label="Loading member notes…" />
                        </div>
                      ) : reviews.length > 0 ? (
                        <div className="space-y-3">
                          {reviews.map((rev) => (
                            <div
                              key={rev.id}
                              className="rounded-lg border border-slate-200 bg-white p-4 shadow-2xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                                <div className="flex items-center gap-2">
                                  <Avatar name={rev.reviewer_name ?? 'R'} size="sm" />
                                  <span className="font-semibold text-sm text-slate-800">
                                    {rev.reviewer_name}
                                  </span>
                                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                                    {STAGE_LABELS[rev.stage as Stage]}
                                  </span>
                                </div>
                                {rev.submitted_at ? (
                                  <span className="text-xs text-slate-400">
                                    Submitted {formatDate(rev.submitted_at)}
                                  </span>
                                ) : (
                                  <span className="rounded bg-warning-bg px-1.5 py-0.5 text-[11px] font-medium text-warning-fg">
                                    Draft
                                  </span>
                                )}
                              </div>

                              {/* Category Scores */}
                              <div className="mt-2.5 flex flex-wrap gap-1.5">
                                {ROUND_CONFIG[rev.stage as Stage]?.categories.map((cat) => (
                                  <span
                                    key={cat.id}
                                    className="rounded bg-bruin-50 px-2 py-0.5 text-xs font-semibold text-bruin-800"
                                  >
                                    {cat.label}: {rev.scores[cat.id] ?? '—'}
                                  </span>
                                ))}
                              </div>

                              {/* Qualitative Notes with Keyword Highlighting */}
                              {ROUND_CONFIG[rev.stage as Stage]?.noteFields.map((field) => {
                                const text = rev.note_fields[field.id]
                                if (!text) return null
                                return (
                                  <div key={field.id} className="mt-2.5 rounded bg-slate-50 p-2.5">
                                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                                      {field.label}
                                    </div>
                                    <p className="mt-1 text-xs text-slate-700 leading-relaxed whitespace-pre-wrap">
                                      <HighlightedText text={text} terms={selectedTerm?.surfaceForms ?? null} />
                                    </p>
                                  </div>
                                )
                              })}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/50 p-6 text-center">
                          <p className="text-xs text-slate-400 italic">
                            {selectedTerm
                              ? `No member notes containing "${selectedTerm.word}" found.`
                              : `No member notes recorded yet for this round.`}
                          </p>
                          {selectedTerm && (
                            <button
                              onClick={() => onSelectTerm(null)}
                              className="mt-2 text-xs font-medium text-bruin-600 hover:underline cursor-pointer"
                            >
                              Clear keyword filter
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )

                  if (currentStage === 'group_showcase') {
                    const showcaseReviews = displayedReviews.filter(r => r.stage === 'group_showcase')
                    const finalRoundReviews = displayedReviews.filter(r => r.stage === 'final_round')
                    const showcaseTotal = stageReviews.filter(r => r.stage === 'group_showcase').length
                    const finalRoundTotal = stageReviews.filter(r => r.stage === 'final_round').length
                    return (
                      <div className="space-y-6">
                        {renderNotesSection('Showcase Member Notes', showcaseReviews, showcaseTotal)}
                        {renderNotesSection('Final Round Member Notes', finalRoundReviews, finalRoundTotal)}
                      </div>
                    )
                  }
                  
                  return renderNotesSection(`${STAGE_LABELS[currentStage]} Member Notes & Feedback`, displayedReviews, stageReviews.length)
                })()}
              </section>
            )}
          </div>
        </div>
      ) : (
        <div className="flex h-full items-center justify-center p-8">
          <EmptyState
            title="Select a candidate"
            hint="Click on any applicant from the roster on the left to view their feedback and application dossier."
          />
        </div>
      )}
    </Card>
  )
}
