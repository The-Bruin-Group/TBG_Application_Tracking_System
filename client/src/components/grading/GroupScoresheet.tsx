import { useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { groupSubmission } from '../../lib/gradingQueue'
import type { Application, GradeCategory, NoteField, Review, RubricBand, Stage } from '../../types'
import { NOTE_MAX_LENGTH } from '../../types'
import { GuidanceDrawer } from '../GuidancePanel'
import { noteBoxClass } from '../formClasses'
import { Avatar, Button, Card, Tag } from '../ui'
import { useMediaQuery } from '../../lib/useMediaQuery'
import { InterviewContext } from './GradingDocuments'
import { NoteCounter, SaveFix, saveStatusText } from './GradingPane'
import type { QueueRow } from './QueuePanel'
import { RubricScale, ScoreScale } from './ScoreScale'
import { useReviewDrafts, type Draft } from './useReviewDrafts'

/**
 * The card's one header badge. Submitted wins: a grade that went in is the
 * final word. Otherwise the slot is reserved for attendance, and a present,
 * in-progress card shows nothing — the save line under the notes says where it is.
 */
function StatusPill({ draft, absent }: { draft: Draft; absent: boolean }) {
  if (draft.submittedAt && draft.ready) return <Tag tone="good">Submitted</Tag>
  if (absent) return <Tag tone="bad">Not present</Tag>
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
  onSettle,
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
  onSettle: (keep: 'theirs' | 'mine') => void
  onOpenBackground: () => void
}) {
  const submitted = Boolean(draft.submittedAt) && draft.ready
  const meta = [app.major, app.grad_year].filter(Boolean).join(' · ')
  const errored = draft.status === 'error' || draft.tooLong

  return (
    <Card className="min-w-0 px-7 py-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Avatar name={app.full_name} headshotUrl={app.headshot_thumb_url} />
        <div className="min-w-0 flex-1 basis-40">
          <h3 className="truncate text-sm font-semibold text-slate-900">{app.full_name}</h3>
          {meta && <p className="text-sm text-slate-600">{meta}</p>}
        </div>
        <Button variant="ghost" size="sm" onClick={onOpenBackground}>
          Background
        </Button>
        <StatusPill draft={draft} absent={absent} />
      </div>

      {/* Dimmed rather than disabled for someone not checked in: check-in can lag
          the door, so a grader who saw them can still score. Focus brings it back. */}
      <div className={`mt-4 transition-opacity ${absent && !submitted ? 'opacity-50 focus-within:opacity-100' : ''}`}>
        <div className="grid grid-cols-1 items-start gap-x-6 gap-y-4 md:grid-cols-[18.75rem_minmax(0,1fr)]">
          <div className="space-y-4">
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
          </div>
          <div className="space-y-4">
            {noteFields.map((field) => {
              const id = `note-${app.id}-${field.id}`
              const text = draft.notes[field.id] ?? ''
              return (
                <div key={field.id}>
                  <div className="flex items-baseline justify-between gap-2">
                    <label htmlFor={id} className="text-sm font-medium text-slate-800">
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
                    rows={2}
                    placeholder={field.placeholder}
                    // Grows with the text (where supported) up to a cap, then scrolls.
                    className={noteBoxClass(text.length > NOTE_MAX_LENGTH)}
                  />
                </div>
              )
            })}
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
          <p aria-live="polite" className={`min-w-0 flex-1 text-sm ${errored ? 'text-danger-fg' : 'text-slate-600'}`}>
            {saveStatusText(draft)}
            <SaveFix draft={draft} onRetry={onRetry} onSettle={onSettle} />
          </p>
          {!submitted && (
            <Button
              variant="secondary"
              onClick={onSubmit}
              disabled={!groupReady || draft.status === 'submitting' || disabled}
              title={groupReady ? undefined : 'Score everyone in the group before submitting.'}
            >
              {draft.status === 'submitting' ? 'Submitting…' : 'Submit'}
            </Button>
          )}
        </div>
      </div>
    </Card>
  )
}

/**
 * Every candidate in a group on one screen, one card each: the way a coffee
 * chat or showcase actually runs, with the whole group in the room.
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
  headingSlots,
  categories,
  bands,
  noteFields,
  groupNote,
  disabled,
  onSaved,
  groupPicker,
}: {
  rows: QueueRow[]
  /** Who is checked in for this round; null until attendance has loaded. */
  checkedInAppIds: Set<string> | null
  stage: Stage
  reviewerId: string
  groupLabel: string
  /** The page heading's second line, and its buttons. */
  headingSlots: { progress: HTMLElement | null; actions: HTMLElement | null }
  categories: GradeCategory[]
  bands: RubricBand[]
  noteFields: NoteField[]
  /** The notes box for the group as a whole, below the cards. */
  groupNote?: ReactNode
  disabled: boolean
  onSaved: (review: Review) => void
  /** The group switcher, in the page heading. */
  groupPicker: ReactNode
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

  const sheetSide = sheetFromSide ? 'right' : 'bottom'

  return (
    <div className="space-y-4">
      {headingSlots.progress &&
        createPortal(`${groupLabel} · ${submittedCount} of ${rows.length} submitted · saves as you go`, headingSlots.progress)}
      {headingSlots.actions &&
        createPortal(
          <div className="flex items-center gap-2">
            {groupPicker}
            {!rubricBeside && (
              <Button variant="secondary" onClick={() => setRubricOpen(true)} className="shrink-0">
                Rubric
              </Button>
            )}
          </div>,
          headingSlots.actions,
        )}

      {/* grid-cols-1, not an implicit column: an implicit track grows to its
          widest content, and one long unbroken line in a notes box (which sizes
          to its text) pushed every card off the side of a phone. */}
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_16.5rem]">
        <div className="min-w-0 space-y-4">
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
              onSettle={(keep) => drafts.settle(row.app.id, keep)}
              onOpenBackground={() => setBackground(row.app)}
            />
          ))}
          {groupNote}
        </div>
        {rubricBeside && <Card className="sticky top-0 px-7 py-6">
            <h3 className="text-base font-semibold text-slate-900">What the numbers mean</h3>
            <RubricScale bands={bands} />
          </Card>}
      </div>

      {/*
        Pinned to the bottom of the page while the cards scroll. Sticky offsets
        are measured inside <main>'s padding, so the negative bottom pulls it
        down onto the edge: full-bleed and clear of the iPhone home bar on a
        phone, a floating bar from md up.
      */}
      <div className="sticky -bottom-[calc(1.5rem+env(safe-area-inset-bottom))] z-20 -mx-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-slate-200 bg-card/95 px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] shadow-[0_-4px_12px_rgba(15,23,42,0.06)] backdrop-blur-sm md:-bottom-2 md:mx-0 md:rounded-2xl md:border-0 md:px-5 md:py-4 md:shadow-lg">
        <p className="min-w-0 flex-1 text-sm font-semibold text-slate-900">
          {submittedCount} of {rows.length} submitted
          {bulk.failed > 0 && (
            <span className="ml-2 font-medium text-danger-fg">
              {bulk.failed} didn&apos;t submit. See {bulk.failed === 1 ? 'its card' : 'their cards'}.
            </span>
          )}
        </p>
        {submittedCount < rows.length && (
          <Button onClick={submitGroup} disabled={!group.canSubmit || bulk.busy || disabled}>
            {submitLabel}
          </Button>
        )}
      </div>

      {rubricOpen && !rubricBeside && (
        <GuidanceDrawer
          title="What the numbers mean"
          label="Rubric"
          side={sheetSide}
          onClose={() => setRubricOpen(false)}
          className="sm:max-w-sm"
        >
          <div className="px-7">
            <RubricScale bands={bands} />
          </div>
        </GuidanceDrawer>
      )}

      {background && (
        <GuidanceDrawer
          title={background.full_name}
          label={`${background.full_name}, background`}
          side={sheetSide}
          onClose={() => setBackground(null)}
          className="sm:max-w-xl"
        >
          <div className="px-7">
            <InterviewContext app={background} />
          </div>
        </GuidanceDrawer>
      )}
    </div>
  )
}
