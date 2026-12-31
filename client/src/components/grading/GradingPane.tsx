import { useState } from 'react'
import type { Application, GradeCategory, NoteField, Review, RubricBand, Stage } from '../../types'
import { NOTE_MAX_LENGTH, NOTE_WARN_REMAINING, roundLabel, STAGE_LABELS, isLiveRound } from '../../types'
import { Card, formatDate } from '../ui'
import { useMediaQuery } from '../../lib/useMediaQuery'
import { CandidateIdentity, FinalRoundBar, NavArrows } from './GradingNav'
import { InterviewContext, ResumeDocument } from './GradingDocuments'
import { FinalRoundGuidelines } from './FinalRoundGuidelines'
import { FinalRoundRubric } from './FinalRoundRubric'
import { ScoreScale, bandSelected } from './ScoreScale'
import { useReviewDrafts, type Draft } from './useReviewDrafts'

/** "1,240 / 20,000", amber in the last NOTE_WARN_REMAINING and red over it. */
export function NoteCounter({ length, id }: { length: number; id?: string }) {
  const tone =
    length > NOTE_MAX_LENGTH ? 'font-semibold text-danger-fg'
    : length > NOTE_MAX_LENGTH - NOTE_WARN_REMAINING ? 'text-warning-fg'
    : 'text-slate-400'
  return (
    <span id={id} className={`tabular text-[11px] ${tone}`}>
      {length.toLocaleString()} / {NOTE_MAX_LENGTH.toLocaleString()}
    </span>
  )
}

/** What the auto-save is doing, for the line beside a submit button. */
export function saveStatusText(draft: Draft): string {
  switch (draft.status) {
    case 'saving':
      return 'Saving…'
    case 'submitting':
      return 'Submitting…'
    case 'error':
      return draft.error ?? 'Could not save.'
    case 'saved':
      return draft.submittedAt ? `Submitted ${formatDate(draft.submittedAt)} · changes saved` : 'Draft saved'
    default:
      if (draft.tooLong) return `Notes are over ${NOTE_MAX_LENGTH.toLocaleString()} characters. Shorten them to save.`
      if (draft.submittedAt) return `Submitted ${formatDate(draft.submittedAt)}`
      return draft.started ? 'Draft saved' : 'Saves as you go.'
  }
}

/** What the grader can do about a save that failed, beside the line that says why. */
export function SaveFix({
  draft,
  onRetry,
  onSettle,
}: {
  draft: Draft
  onRetry: () => void
  onSettle: (keep: 'theirs' | 'mine') => void
}) {
  if (draft.status !== 'error' || draft.tooLong) return null
  const button = (label: string, onClick: () => void) => (
    <button type="button" onClick={onClick} className="ml-1.5 font-semibold underline underline-offset-2">
      {label}
    </button>
  )
  if (!draft.stale) return button('Retry', onRetry)
  return (
    <>
      {button('Use the other version', () => onSettle('theirs'))}
      {button('Keep this one', () => onSettle('mine'))}
    </>
  )
}

export function NoteFieldsCard({
  fields,
  values,
  onChange,
  onBlur,
  disabled,
}: {
  fields: NoteField[]
  values: Record<string, string>
  onChange: (id: string, value: string) => void
  onBlur?: () => void
  disabled?: boolean
}) {
  if (fields.length === 0) return null
  const single = fields.length === 1

  return (
    <Card className="space-y-4 px-5 py-4">
      {!single && <h3 className="text-sm font-semibold text-slate-900">Notes</h3>}
      {fields.map((field) => {
        const text = values[field.id] ?? ''
        return (
          <div key={field.id}>
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor={`note-${field.id}`} className="text-sm font-semibold text-slate-900">
                {field.label}
              </label>
              <NoteCounter length={text.length} id={`note-${field.id}-count`} />
            </div>
            {/*
              No maxLength. The browser enforces it by silently dropping the
              tail of a paste, and at 20,000 characters that is likely to be a
              block someone meant to keep. Going over is allowed and then
              reported: the counter and the border turn red, and useReviewDrafts
              holds the save rather than sending what the server would refuse.
            */}
            <textarea
              id={`note-${field.id}`}
              value={text}
              onChange={(e) => onChange(field.id, e.target.value)}
              onBlur={onBlur}
              disabled={disabled}
              aria-invalid={text.length > NOTE_MAX_LENGTH}
              aria-describedby={`note-${field.id}-count`}
              rows={single ? 6 : 3}
              placeholder={field.placeholder}
              className={`mt-1.5 w-full rounded-lg border px-3 py-2 text-sm outline-none placeholder:text-slate-400 focus:ring-1 ${
                text.length > NOTE_MAX_LENGTH
                  ? 'border-danger focus:border-danger focus:ring-danger'
                  : 'border-slate-300 focus:border-bruin-500 focus:ring-bruin-500'
              } ${disabled ? 'cursor-not-allowed bg-slate-50 text-slate-500' : ''}`}
            />
          </div>
        )
      })}
    </Card>
  )
}

export function GradingPane({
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
  disabled,
}: {
  app: Application
  review: Review | null
  reviewerId: string
  stage: Stage
  categories: GradeCategory[]
  guidance: RubricBand[]
  noteFields: NoteField[]
  /** A save landed; fold the returned review into what the screen has loaded. */
  onSaved: (review: Review) => void
  onNext: () => void
  isMember: boolean
  onOpenQueue: () => void
  onQueuePrev: () => void
  onQueueNext: () => void
  hasPrev: boolean
  hasNext: boolean
  queuePosition: number
  queueLength: number
  disabled?: boolean
}) {
  const drafts = useReviewDrafts({
    rows: [{ app, review }],
    stage,
    reviewerId,
    categoryIds: categories.map((c) => c.id),
    disabled: disabled ?? false,
    onSaved,
  })
  const draft = drafts.draft(app.id)
  const scores = draft.scores
  const total = categories.length

  /**
   * The two reference panels.
   *
   * Local state rather than props from the screen, unlike the queue: nothing
   * above this component has an interest in whether a grader has the rubric
   * open. The content is final-round-only, so the gate is explicit even though
   * the group rounds reach GroupScoresheet instead of this pane today.
   */
  const [guidelinesOpen, setGuidelinesOpen] = useState(false)
  const [rubricOpen, setRubricOpen] = useState(false)
  const isFinalRound = stage === 'final_round'
  // Same breakpoint the group scoresheet's rubric sheet uses: a slide-over from
  // the side has nowhere to go on a phone.
  const sheetSide = useMediaQuery('(min-width: 640px)') ? 'right' : 'bottom'

  async function submitAndNext() {
    if (await drafts.submit(app.id)) onNext()
  }

  const shown =
    stage === 'application'
      ? categories.filter((c) => c.id === 'resume')
      : categories

  /**
   * The application round is the only one whose bands carry `detail`, so it is
   * the only one the expanded list is worth its height for.
   */
  const compactScores = stage !== 'application'

  const rubric = {
    title: `${STAGE_LABELS[stage]} Rubric`,
    bands: guidance,
  }

  const material =
    stage === 'application' ? (
      <ResumeDocument app={app} isMember={isMember} />
    ) : (
      <InterviewContext app={app} />
    )

  const notesCard = (
    <NoteFieldsCard
      fields={noteFields}
      values={draft.notes}
      onChange={(id, value) => drafts.setNote(app.id, id, value)}
      onBlur={() => drafts.flush(app.id)}
      disabled={disabled}
    />
  )

  const leftColumn = (
    <>
      {notesCard}
      {material}
    </>
  )

  return (
    <div className="space-y-5">
      {isLiveRound(stage) ? (
        <FinalRoundBar
          app={app}
          onPick={onOpenQueue}
          onOpenGuidelines={isFinalRound ? () => setGuidelinesOpen(true) : undefined}
          onOpenRubric={isFinalRound ? () => setRubricOpen(true) : undefined}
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
              {roundLabel(app.stage)}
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
              {roundLabel(app.stage)}
            </span>
            <span className="rounded-full bg-gold-500 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-bruin-900">
              Applied {formatDate(app.submitted_at)}
            </span>
            {/* Lived in the app's top bar until the grading screens stopped
                using it; the member banner above has its own. */}
            {queueLength > 0 && (
              <button
                type="button"
                onClick={onOpenQueue}
                className="rounded-lg border border-white/25 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-white/10"
              >
                Queue
                <span className="ml-1.5 text-bruin-200">{queueLength}</span>
              </button>
            )}
          </div>
        </div>
      )}

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="space-y-5">{leftColumn}</div>

        <div className="space-y-4 xl:sticky xl:top-0">
          {/*
            Interview rounds get the compact picker; the application round keeps
            the expanded list.

            The expanded row is built around `band.detail`, and the live rounds
            seed every detail as an empty string (db/schema.sql), so three
            categories cost about 1,100px to render five words each — more than
            the viewport, which is why the sticky column above could never
            actually stick. The application round's bands do carry detail, where
            that height buys something.

            What the expanded list showed and this does not is all five titles
            at once. They are on hover, on the radio's aria-label, and in full
            with their definitions in the Rubric panel, which is the surface
            that now owns the rubric.
          */}
          {compactScores ? (
            <Card className="space-y-4 px-4 py-4">
              {shown.map((category) => (
                <ScoreScale
                  key={category.id}
                  label={category.label}
                  bands={rubric.bands}
                  value={scores[category.id] ?? null}
                  onChange={(score) => drafts.setScore(app.id, category.id, score)}
                  onClear={
                    disabled ? undefined : () => drafts.setScore(app.id, category.id, null)
                  }
                  disabled={disabled}
                />
              ))}
            </Card>
          ) : (
            shown.map((category) => {
            const value = scores[category.id] ?? null
            return (
              <Card key={category.id}>
                <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
                  <h3 className="text-sm font-semibold text-slate-900">
                    {shown.length > 1 ? `${rubric.title} - ${category.label}` : rubric.title}
                  </h3>
                  {value !== null && (
                    <button
                      type="button"
                      onClick={() => drafts.setScore(app.id, category.id, null)}
                      className="text-xs font-medium text-slate-500 hover:text-danger cursor-pointer"
                    >
                      Reset
                    </button>
                  )}
                </div>
                <div className="divide-y divide-slate-200">
                  {rubric.bands.map((band) => {
                    const isSelected = value === band.score
                    
                    const rowColor = isSelected
                      ? bandSelected(band.score)
                      : 'bg-white text-slate-800 hover:bg-slate-50'

                    return (
                      <button
                        key={band.score}
                        type="button"
                        disabled={disabled}
                        onClick={() => drafts.setScore(app.id, category.id, band.score)}
                        className={`flex w-full text-left items-start gap-4 px-5 py-5 transition-all cursor-pointer disabled:cursor-not-allowed ${rowColor}`}
                      >
                        <span
                          className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-xs font-bold transition-colors ${
                            isSelected
                              ? 'bg-white/25 text-white'
                              : 'bg-slate-100 text-slate-500'
                          }`}
                        >
                          {band.score}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span
                            className={`block text-sm font-bold ${
                              isSelected ? 'text-white' : 'text-slate-900'
                            } ${!band.detail && 'pt-0.5'}`}
                          >
                            {band.title}
                          </span>
                          {band.detail && (
                            <span
                              className={`block text-xs leading-relaxed mt-1 ${
                                isSelected ? 'text-white/90' : 'text-slate-500'
                              }`}
                            >
                              {band.detail}
                            </span>
                          )}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </Card>
            )
            })
          )}

          <Card className="px-5 py-4">
            <button
              onClick={submitAndNext}
              disabled={!draft.ready || draft.tooLong || draft.status === 'submitting' || disabled}
              className="rounded-lg bg-bruin-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-bruin-700 disabled:cursor-not-allowed disabled:bg-slate-300"
            >
              {draft.status === 'submitting' ? 'Submitting…' : 'Submit & next'}
            </button>

            <p
              aria-live="polite"
              className={`mt-2 text-xs ${draft.status === 'error' || draft.tooLong ? 'text-danger-fg' : 'text-slate-500'}`}
            >
              {!draft.ready && draft.status !== 'error'
                ? `Score all ${total} categories to submit. ${saveStatusText(draft)}`
                : saveStatusText(draft)}
              <SaveFix
                draft={draft}
                onRetry={() => drafts.retry(app.id)}
                onSettle={(keep) => drafts.settle(app.id, keep)}
              />
            </p>
          </Card>
        </div>
      </div>

      {guidelinesOpen && (
        <FinalRoundGuidelines side={sheetSide} onClose={() => setGuidelinesOpen(false)} />
      )}
      {rubricOpen && <FinalRoundRubric side={sheetSide} onClose={() => setRubricOpen(false)} />}
    </div>
  )
}
