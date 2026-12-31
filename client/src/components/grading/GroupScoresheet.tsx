import { useState, type ReactNode } from 'react'
import { groupSubmission } from '../../lib/gradingQueue'
import type { Application, GradeCategory, NoteField, Review, RubricBand, Stage } from '../../types'
import { NOTE_MAX_LENGTH } from '../../types'
import { Avatar, Card, Drawer } from '../ui'
import { CheckIcon } from '../icons'
import { MOBILE_QUERY, useMediaQuery } from '../../lib/useMediaQuery'
import { InterviewContext } from './GradingDocuments'
import { NoteCounter, saveStatusText } from './GradingPane'
import type { QueueRow } from './QueuePanel'
import { RubricReference, ScoreScale } from './ScoreScale'
import { useReviewDrafts, type Draft } from './useReviewDrafts'

/**
 * The card's one header badge. Submitted wins: a grade that went in is the
 * final word. Otherwise the slot is reserved for attendance, and a present,
 * in-progress card shows nothing — the save line under the notes says where it is.
 */
function StatusPill({ draft, absent }: { draft: Draft; absent: boolean }) {
  if (draft.submittedAt && draft.ready) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-success-bg px-2 py-0.5 text-[11px] font-semibold text-success-fg">
        <CheckIcon className="h-3 w-3" /> Submitted
      </span>
    )
  }
  if (absent) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-danger-bg px-2 py-0.5 text-[11px] font-semibold text-danger-fg ring-1 ring-inset ring-danger/40">
        <span className="h-1.5 w-1.5 rounded-full bg-danger" />
        Not Present
      </span>
    )
  }
  return null
}

/** One candidate: who they are, their score(s), one notes box, and Submit. */
function CandidateScoreCard({
  app,
  draft,
  absent,
  categories,
  bands,
  noteFields,
  disabled,
  onScore,
  onNote,
  onNotesBlur,
  groupReady,
  onSubmit,
  onRetry,
  onOpenBackground,
}: {
  app: Application
  draft: Draft
  /** Not checked in (attendance loaded). The card dims but stays gradeable. */
  absent: boolean
  categories: GradeCategory[]
  bands: RubricBand[]
  noteFields: NoteField[]
  disabled: boolean
  onScore: (categoryId: string, score: number | null) => void
  onNote: (fieldId: string, text: string) => void
  onNotesBlur: () => void
  /** Everyone in the group is scored, so any card may be submitted. */
  groupReady: boolean
  onSubmit: () => void
  onRetry: () => void
  onOpenBackground: () => void
}) {
  const submitted = Boolean(draft.submittedAt) && draft.ready
  const meta = [app.major, app.grad_year ? `Class of ${app.grad_year}` : null].filter(Boolean).join(' · ')
  const errored = draft.status === 'error' || draft.tooLong

  return (
    <Card className="flex min-w-0 flex-col">
      <div className="flex items-center gap-3 border-b border-slate-100 px-4 py-3">
        <Avatar name={app.full_name} headshotUrl={app.headshot_thumb_url} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-semibold text-slate-900">{app.full_name}</h3>
          {meta && <p className="truncate text-xs text-slate-500">{meta}</p>}
        </div>
        <StatusPill draft={draft} absent={absent} />
      </div>

      {/* Dimmed rather than disabled for someone not checked in: check-in can lag
          the door, so a grader who saw them can still score. Focus brings it back. */}
      <div
        className={`flex flex-1 flex-col transition-opacity ${
          absent && !submitted ? 'opacity-50 focus-within:opacity-100' : ''
        }`}
      >
      <div className="flex-1 space-y-4 px-4 py-4">
        {categories.map((category) => (
          <ScoreScale
            key={category.id}
            label={category.label}
            bands={bands}
            value={draft.scores[category.id] ?? null}
            onChange={(score) => onScore(category.id, score)}
            // A submitted grade stays complete: change a score, don't empty it.
            onClear={submitted ? undefined : () => onScore(category.id, null)}
            disabled={disabled}
          />
        ))}

        {noteFields.map((field) => {
          const id = `note-${app.id}-${field.id}`
          const text = draft.notes[field.id] ?? ''
          return (
            <div key={field.id}>
              <div className="flex items-baseline justify-between gap-2">
                <label htmlFor={id} className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  {field.label}
                </label>
                <NoteCounter length={text.length} id={`${id}-count`} />
              </div>
              <textarea
                id={id}
                value={text}
                onChange={(e) => onNote(field.id, e.target.value)}
                onBlur={onNotesBlur}
                disabled={disabled}
                // No maxLength, for the reason NoteFieldsCard gives: it drops
                // the tail of a long paste without saying so.
                aria-invalid={text.length > NOTE_MAX_LENGTH}
                aria-describedby={`${id}-count`}
                rows={4}
                placeholder={field.placeholder}
                // Grows with the text (where supported) up to a cap, then scrolls.
                className={`mt-1.5 block max-h-80 min-h-24 w-full resize-y rounded-lg border px-3 py-2 text-sm outline-none [field-sizing:content] placeholder:text-slate-400 focus:ring-1 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-500 ${
                  text.length > NOTE_MAX_LENGTH
                    ? 'border-danger focus:border-danger focus:ring-danger'
                    : 'border-slate-300 focus:border-bruin-500 focus:ring-bruin-500'
                }`}
              />
            </div>
          )
        })}
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-slate-100 px-4 py-3">
        <button
          type="button"
          onClick={onOpenBackground}
          className="min-h-9 rounded-lg px-2 text-xs font-semibold text-bruin-700 hover:bg-bruin-50"
        >
          Background
        </button>
        <p
          aria-live="polite"
          className={`min-w-0 flex-1 text-xs ${errored ? 'text-danger-fg' : 'text-slate-500'}`}
        >
          {saveStatusText(draft)}
          {draft.status === 'error' && !draft.tooLong && (
            <button type="button" onClick={onRetry} className="ml-1.5 font-semibold underline underline-offset-2">
              Retry
            </button>
          )}
        </p>
        {!submitted && (
          <button
            type="button"
            onClick={onSubmit}
            disabled={!groupReady || draft.status === 'submitting' || disabled}
            title={groupReady ? undefined : 'Score everyone in the group before submitting.'}
            className="min-h-9 rounded-lg bg-bruin-600 px-3.5 text-sm font-medium text-white hover:bg-bruin-700 disabled:cursor-not-allowed disabled:bg-slate-300"
          >
            {draft.status === 'submitting' ? 'Submitting…' : 'Submit'}
          </button>
        )}
      </div>
      </div>
    </Card>
  )
}

/**
 * Every candidate in a group on one screen, graded side by side — the way a
 * coffee chat or showcase actually runs, with the whole group in the room.
 *
 * Cards save themselves as the grader goes. Nothing is submitted until everyone
 * in the group is scored (groupSubmission); then the bar pinned to the bottom
 * submits the whole group, and each card's own Submit works too. The rubric is
 * shown once: a column beside the cards on wide screens, a sheet elsewhere.
 *
 * Key it by group: drafts are seeded from `rows` when it mounts.
 */
export function GroupScoresheet({
  rows,
  checkedInAppIds,
  stage,
  reviewerId,
  groupLabel,
  categories,
  bands,
  rubricTitle,
  noteFields,
  groupNote,
  disabled,
  onSaved,
  renderGroupPicker,
}: {
  rows: QueueRow[]
  /** Who is checked in for this round; null until attendance has loaded. */
  checkedInAppIds: Set<string> | null
  stage: Stage
  reviewerId: string
  groupLabel: string
  categories: GradeCategory[]
  bands: RubricBand[]
  rubricTitle: string
  noteFields: NoteField[]
  /** The notes box for the group as a whole, above the cards. */
  groupNote?: ReactNode
  disabled: boolean
  onSaved: (review: Review) => void
  /**
   * The group switcher. It sits with the rubric: at the top of the rubric
   * column on wide screens (stretched to the column), and beside the Rubric
   * button where the rubric is a sheet — only one is mounted at a time.
   */
  renderGroupPicker?: (stretch: boolean) => ReactNode
}) {
  const drafts = useReviewDrafts({
    rows,
    stage,
    reviewerId,
    categoryIds: categories.map((c) => c.id),
    disabled,
    onSaved,
  })
  const rubricBeside = useMediaQuery('(min-width: 1280px)')
  const phone = useMediaQuery(MOBILE_QUERY)
  const sheetFromSide = useMediaQuery('(min-width: 640px)')
  const [rubricOpen, setRubricOpen] = useState(false)
  const [background, setBackground] = useState<Application | null>(null)
  const [bulk, setBulk] = useState<{ busy: boolean; failed: number }>({ busy: false, failed: 0 })

  const cards = rows.map((row) => ({
    row,
    draft: drafts.draft(row.app.id),
    // Unknown attendance counts as present, so a slow request never loosens the group rule.
    absent: checkedInAppIds !== null && !checkedInAppIds.has(row.app.id),
  }))
  const submittedCount = cards.filter(({ draft }) => draft.submittedAt && draft.ready).length
  // Absent and unscored: left out of Submit all, and named so the smaller count makes sense.
  const skippedAbsent = cards.filter(
    ({ draft, absent }) => absent && !draft.ready && !draft.submittedAt,
  ).length
  // Nobody is submitted until everybody is scored — see groupSubmission.
  const group = groupSubmission(
    cards.map(({ row, draft, absent }) => ({
      id: row.app.id,
      ready: draft.ready,
      submitted: Boolean(draft.submittedAt) && draft.ready,
      tooLong: draft.tooLong,
      absent,
    })),
  )

  async function submitGroup() {
    setBulk({ busy: true, failed: 0 })
    const results = await Promise.all(group.toSubmit.map((id) => drafts.submit(id)))
    setBulk({ busy: false, failed: results.filter((ok) => !ok).length })
  }

  const submitLabel = bulk.busy
    ? 'Submitting…'
    : group.canSubmit
      ? `Submit all ${group.toSubmit.length}${skippedAbsent > 0 ? ` · ${skippedAbsent} not present` : ''}`
      : group.unscored > 0
        ? `Score ${group.unscored} more to submit`
        : group.tooLong === 0
          ? 'Nothing to submit yet'
          : `Shorten ${group.tooLong === 1 ? 'a note' : `${group.tooLong} notes`} to submit`

  const rubric = <RubricReference title={rubricTitle} bands={bands} />
  const sheetSide = sheetFromSide ? 'right' : 'bottom'

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        {/* On phones the group selector stands in for the heading: it names the
            group too, and three things in one 375px row didn't fit. The heading
            stays for screen readers. */}
        <h2
          className={
            phone && renderGroupPicker
              ? 'sr-only'
              : 'font-display text-lg font-semibold tracking-tight text-slate-900'
          }
        >
          {groupLabel}
          {/* A real separator: the gap is only a margin, so without it a screen
              reader read "Group 34 candidates". */}
          <span className="sr-only">, </span>
          <span className="ml-2 font-sans text-sm font-normal text-slate-500">
            {rows.length} candidate{rows.length === 1 ? '' : 's'}
          </span>
        </h2>
        {!rubricBeside && (
          <div className={`flex items-center gap-2 ${phone ? 'min-w-0 flex-1' : ''}`}>
            {phone ? (
              <div className="min-w-0 flex-1">{renderGroupPicker?.(true)}</div>
            ) : (
              renderGroupPicker?.(false)
            )}
            <button
              type="button"
              onClick={() => setRubricOpen(true)}
              className="min-h-10 shrink-0 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 shadow-sm hover:bg-slate-50"
            >
              Rubric
            </button>
          </div>
        )}
      </div>

      {/* grid-cols-1, not an implicit column: an implicit track grows to its
          widest content, and one long unbroken line in a notes box (which sizes
          to its text) pushed every card off the side of a phone. */}
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
          {groupNote && <div className="min-w-0 md:col-span-2">{groupNote}</div>}
          {cards.map(({ row, draft, absent }) => (
            <CandidateScoreCard
              key={row.app.id}
              app={row.app}
              draft={draft}
              absent={absent}
              categories={categories}
              bands={bands}
              noteFields={noteFields}
              disabled={disabled}
              onScore={(categoryId, score) => drafts.setScore(row.app.id, categoryId, score)}
              onNote={(fieldId, text) => drafts.setNote(row.app.id, fieldId, text)}
              onNotesBlur={() => drafts.flush(row.app.id)}
              // An absent, unscored card isn't in the group's submission, so its own Submit stays off.
              groupReady={group.canSubmit && draft.ready}
              onSubmit={() => void drafts.submit(row.app.id)}
              onRetry={() => drafts.retry(row.app.id)}
              onOpenBackground={() => setBackground(row.app)}
            />
          ))}
        </div>
        {rubricBeside && (
          // The picker sits above the rubric card, not inside it: the card
          // clips its contents (overflow-hidden), which would cut off the
          // picker's list. z-10 keeps that list over the cards beside it.
          <div className="sticky top-0 z-10 space-y-3">
            {renderGroupPicker?.(true)}
            <Card className="overflow-hidden">{rubric}</Card>
          </div>
        )}
      </div>

      {/*
        Pinned to the bottom of the page while the cards scroll. Sticky offsets
        are measured inside <main>'s padding, so the negative bottom pulls it
        down onto the edge: full-bleed and clear of the iPhone home bar on a
        phone, a floating bar from md up.
      */}
      <div className="sticky -bottom-[calc(1.5rem+env(safe-area-inset-bottom))] z-20 -mx-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-slate-200 bg-white/95 px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] shadow-[0_-4px_12px_rgba(15,23,42,0.06)] backdrop-blur-sm md:-bottom-2 md:mx-0 md:rounded-xl md:border md:pb-3 md:shadow-lg">
        <p className="min-w-0 flex-1 text-sm text-slate-700">
          <span className="tabular font-semibold">{submittedCount}</span> of {rows.length} submitted
          {bulk.failed > 0 && (
            <span className="ml-2 text-xs font-medium text-danger-fg">
              {bulk.failed} didn&apos;t submit — see {bulk.failed === 1 ? 'its card' : 'their cards'}.
            </span>
          )}
        </p>
        {submittedCount < rows.length && (
          <button
            type="button"
            onClick={submitGroup}
            disabled={!group.canSubmit || bulk.busy || disabled}
            className="min-h-10 rounded-lg bg-bruin-600 px-4 text-sm font-semibold text-white hover:bg-bruin-700 disabled:cursor-not-allowed disabled:bg-slate-300"
          >
            {submitLabel}
          </button>
        )}
      </div>

      {rubricOpen && !rubricBeside && (
        <Drawer side={sheetSide} label="Rubric" onClose={() => setRubricOpen(false)} className="sm:max-w-sm">
          <div className="flex items-center justify-end border-b border-slate-200 px-4 py-2">
            <button
              type="button"
              onClick={() => setRubricOpen(false)}
              className="rounded-md px-2 py-1 text-sm text-slate-500 hover:bg-slate-100"
            >
              Close
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{rubric}</div>
        </Drawer>
      )}

      {background && (
        <Drawer
          side={sheetSide}
          label={`${background.full_name} — background`}
          onClose={() => setBackground(null)}
          className="sm:max-w-xl"
        >
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
            <h2 className="truncate text-sm font-semibold text-slate-900">{background.full_name}</h2>
            <button
              type="button"
              onClick={() => setBackground(null)}
              className="rounded-md px-2 py-1 text-sm text-slate-500 hover:bg-slate-100"
            >
              Close
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-bruin-50 p-4">
            <InterviewContext app={background} />
          </div>
        </Drawer>
      )}
    </div>
  )
}
