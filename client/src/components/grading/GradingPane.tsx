import { useState } from 'react'
import type { Application, Review, RubricBand, Stage } from '../../types'
import { STAGE_LABELS, VOTE_LEVELS } from '../../types'
import { saveReview } from '../../api/reviews'
import { analytics } from '../../lib/analytics'
import { Card, formatDate, getVoteButtonClasses } from '../ui'
import { CandidateIdentity, LiveRoundBanner, NavArrows, isLiveRound } from './GradingNav'
import { InterviewContext, ResumeDocument } from './GradingDocuments'

export interface GradeCategory {
  id: string
  label: string
}

export interface NoteField {
  id: string
  label: string
  placeholder?: string
}


export function RubricCard({ title, bands }: { title: string; bands: RubricBand[] }) {
  return (
    <Card>
      <div className="border-b border-slate-200 px-5 py-3">
        <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
      </div>
      <ul className="divide-y divide-slate-100">
        {bands.map((band) => (
          <li key={band.score} className="flex gap-3 px-5 py-2.5">
            <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-slate-100 text-xs font-bold text-slate-600">
              {band.score}
            </span>
            <span className="min-w-0">
              <span className={`block text-xs font-semibold text-slate-800 ${!band.detail && 'pt-0.5'}`}>
                {band.title}
              </span>
              {band.detail && (
                <span className="block text-xs leading-relaxed text-slate-500">
                  {band.detail}
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  )
}

export function NoteFieldsCard({
  fields,
  values,
  onChange,
  disabled,
}: {
  fields: NoteField[]
  values: Record<string, string>
  onChange: (id: string, value: string) => void
  disabled?: boolean
}) {
  if (fields.length === 0) return null
  const single = fields.length === 1

  return (
    <Card className="space-y-4 px-5 py-4">
      {!single && <h3 className="text-sm font-semibold text-slate-900">Notes</h3>}
      {fields.map((field) => (
        <div key={field.id}>
          <label
            htmlFor={`note-${field.id}`}
            className="text-sm font-semibold text-slate-900"
          >
            {field.label}
          </label>
          <textarea
            id={`note-${field.id}`}
            value={values[field.id] ?? ''}
            onChange={(e) => onChange(field.id, e.target.value)}
            disabled={disabled}
            rows={single ? 4 : 3}
            placeholder={field.placeholder}
            className={`mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none placeholder:text-slate-400 focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500 ${
              disabled ? 'cursor-not-allowed bg-slate-50 text-slate-500' : ''
            }`}
          />
        </div>
      ))}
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
  groupNumber,
  groupCount,
  groupLabel,
  disabled,
}: {
  app: Application
  review: Review | null
  reviewerId: string
  stage: Stage
  categories: GradeCategory[]
  guidance: RubricBand[]
  noteFields: NoteField[]
  onSaved: () => void
  onNext: () => void
  isMember: boolean
  onOpenQueue: () => void
  onQueuePrev: () => void
  onQueueNext: () => void
  hasPrev: boolean
  hasNext: boolean
  queuePosition: number
  queueLength: number
  groupNumber: number
  groupCount: number
  groupLabel?: string | null
  disabled?: boolean
}) {
  const [scores, setScores] = useState<Record<string, number | null>>(() => ({
    ...(review?.scores ?? {}),
  }))
  const [noteValues, setNoteValues] = useState<Record<string, string>>(() => {
    const raw = review?.note_fields ?? {}
    const initial: Record<string, string> = { ...raw }

    // Fallback for legacy keys if new keys are not present
    if (stage === 'coffee_chat') {
      if (!initial['cc_impressions'] && initial['fit']) initial['cc_impressions'] = initial['fit']
      if (!initial['cc_topics'] && initial['general']) initial['cc_topics'] = initial['general']
    } else if (stage === 'group_showcase') {
      if (!initial['gi_contribution'] && initial['collaboration']) initial['gi_contribution'] = initial['collaboration']
      if (!initial['gi_impressions'] && initial['problem_solving']) initial['gi_impressions'] = initial['problem_solving']
    } else if (stage === 'final_round') {
      if (!initial['notes']) {
        const legacy = [initial['case_notes'], initial['behavioral']].filter(Boolean).join('\n\n')
        if (legacy) initial['notes'] = legacy
      }
    }
    return initial
  })

  function setNoteField(id: string, value: string) {
    setNoteValues((prev) => ({ ...prev, [id]: value }))
  }
  const [saving, setSaving] = useState<'draft' | 'submit' | null>(null)
  const [savedAt, setSavedAt] = useState<string | null>(review?.submitted_at ?? null)

  const total = categories.length
  const scoredCount = categories.filter((c) => typeof scores[c.id] === 'number').length
  const allScored = total > 0 && scoredCount === total
  const running =
    scoredCount === 0
      ? null
      : categories
          .map((c) => scores[c.id])
          .filter((n): n is number => typeof n === 'number')
          .reduce((a, b) => a + b, 0) / scoredCount

  function setScore(id: string, n: number) {
    setScores((prev) => ({ ...prev, [id]: n }))
  }

  function resetScores() {
    setScores({})
  }

  async function persist(submit: boolean) {
    setSaving(submit ? 'submit' : 'draft')
    const saved = await saveReview({
      applicationId: app.id,
      reviewerId,
      stage,
      scores,
      noteFields: noteValues,
      submit,
    })
    setSavedAt(saved.submitted_at)
    setSaving(null)
    onSaved()
    if (submit) {
      analytics.submitReview({ stage, score: running ?? undefined })
      onNext()
    }
  }

  const shown =
    stage === 'application'
      ? categories.filter((c) => c.id === 'resume')
      : categories

  const rubric = {
    title: `${STAGE_LABELS[stage]} Rubric`,
    bands: guidance,
  }

  const material =
    stage === 'application' ? (
      <ResumeDocument app={app} isMember={isMember} />
    ) : (
      <InterviewContext app={app} isMember={isMember} />
    )

  const notesCard = (
    <NoteFieldsCard fields={noteFields} values={noteValues} onChange={setNoteField} disabled={disabled} />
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
        <LiveRoundBanner
          app={app}
          stage={stage}
          onOpenQueue={onOpenQueue}
          onQueuePrev={onQueuePrev}
          onQueueNext={onQueueNext}
          hasPrev={hasPrev}
          hasNext={hasNext}
          groupNumber={groupNumber}
          groupCount={groupCount}
          groupLabel={groupLabel}
          queuePosition={queuePosition}
          queueLength={queueLength}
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
              {STAGE_LABELS[app.stage]}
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
              {STAGE_LABELS[app.stage]}
            </span>
            <span className="rounded-full bg-gold-500 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-bruin-900">
              Applied {formatDate(app.submitted_at)}
            </span>
          </div>
        </div>
      )}

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="space-y-5">{leftColumn}</div>

        <div className="space-y-4 xl:sticky xl:top-0">
          <RubricCard title={rubric.title} bands={rubric.bands} />

          <Card>
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
              <h3 className="text-sm font-semibold text-slate-900">Scoring</h3>
              {scoredCount > 0 && (
                <button
                  type="button"
                  onClick={resetScores}
                  className="text-xs font-medium text-slate-500 hover:text-danger cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>
            <div className="divide-y divide-slate-100">
              {shown.map((category) => {
                const value = scores[category.id] ?? null
                return (
                  <div key={category.id} className="px-5 py-4">
                    <div className="mb-3 flex items-center justify-between">
                      <span className="text-sm font-semibold text-slate-900">{category.label}</span>
                      {value ? (
                        <span className="rounded-full bg-bruin-800 px-2.5 py-0.5 text-xs font-semibold text-white">
                          Voted: {VOTE_LEVELS.find((v) => v.score === value)?.label}
                        </span>
                      ) : (
                        <span className="rounded-full bg-slate-100 border border-slate-200 px-2.5 py-0.5 text-xs font-medium text-slate-400">
                          Vote: N/A
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-5 gap-2">
                      {VOTE_LEVELS.map((level) => {
                        const isSelected = value === level.score
                        return (
                          <button
                            key={level.score}
                            type="button"
                            disabled={disabled}
                            onClick={() => setScore(category.id, level.score)}
                            className={`flex flex-col items-center justify-center rounded-xl border p-2 text-center transition-all cursor-pointer ${getVoteButtonClasses(level.score, isSelected)}`}
                          >
                            <span className="text-base font-bold">
                              {level.score}
                            </span>
                            <span className="mt-0.5 text-[10px] font-semibold tracking-wide opacity-90 text-balance leading-tight">
                              {level.label}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
            </div>
          </Card>


          <Card className="px-5 py-4">
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => persist(true)}
                disabled={!allScored || saving !== null}
                className="rounded-lg bg-bruin-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-bruin-700 disabled:cursor-not-allowed disabled:bg-slate-300"
              >
                {saving === 'submit' ? 'Submitting…' : 'Submit & next'}
              </button>
              <button
                onClick={() => persist(false)}
                disabled={saving !== null}
                className="rounded-lg border border-slate-300 px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {saving === 'draft' ? 'Saving…' : 'Save draft'}
              </button>
            </div>

            <p className="mt-2 text-xs text-slate-500">
              {!allScored
                ? `Score all ${total} categories to submit.`
                : savedAt
                  ? `Submitted ${formatDate(savedAt)}`
                  : 'Ready to submit.'}
            </p>
          </Card>
        </div>
      </div>
    </div>
  )
}
