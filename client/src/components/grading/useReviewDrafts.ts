import { useEffect, useRef, useState } from 'react'
import { saveReview } from '../../api/reviews'
import { analytics } from '../../lib/analytics'
import type { Application, Review, Stage } from '../../types'
import { NOTE_MAX_LENGTH } from '../../types'

/** Quiet time after the last keystroke or click before a draft saves itself. */
export const AUTOSAVE_MS = 1500

export type SaveStatus = 'idle' | 'saving' | 'submitting' | 'saved' | 'error'

interface DraftValues {
  scores: Record<string, number | null>
  notes: Record<string, string>
}

interface DraftMeta {
  status?: SaveStatus
  error?: string | null
  submittedAt?: string | null
}

/** One candidate's review as the grader is editing it. */
export interface Draft extends DraftValues {
  status: SaveStatus
  error: string | null
  submittedAt: string | null
  /** A review exists on the server (a draft was saved at some point). */
  started: boolean
  /** Every category has a score — the one requirement to submit. */
  ready: boolean
  /** A note is over NOTE_MAX_LENGTH, so the server would refuse it. */
  tooLong: boolean
}

function fromReview(review: Review | null): DraftValues {
  return { scores: { ...(review?.scores ?? {}) }, notes: { ...(review?.note_fields ?? {}) } }
}

const isTooLong = (v: DraftValues) =>
  Object.values(v.notes).some((text) => (text?.length ?? 0) > NOTE_MAX_LENGTH)

function average(scores: Record<string, number | null>): number | undefined {
  const values = Object.values(scores).filter((n): n is number => typeof n === 'number')
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined
}

/**
 * Edit, auto-save and submit reviews for one or more candidates at once.
 *
 * Each candidate saves on its own, AUTOSAVE_MS after the last change, and its
 * saves run one at a time so a slow early save can never land on top of a later
 * one. A saved review is handed to `onSaved` for the caller to fold into what it
 * has loaded — never a refetch, which would put the screen back to its loading
 * spinner and throw away whatever the grader is typing.
 *
 * Saving without submitting never clears submitted_at (the server only ever sets
 * it), so once a review is submitted its later edits simply keep it up to date.
 *
 * Mount it under a key per candidate set: its state is seeded from `rows` once.
 */
export function useReviewDrafts({
  rows,
  stage,
  reviewerId,
  categoryIds,
  disabled,
  onSaved,
}: {
  rows: { app: Application; review: Review | null }[]
  stage: Stage
  reviewerId: string
  categoryIds: string[]
  disabled: boolean
  onSaved: (review: Review) => void
}) {
  const [values, setValues] = useState<Record<string, DraftValues>>({})
  const [meta, setMeta] = useState<Record<string, DraftMeta>>({})

  // Saves run from timers and chained promises, long after the render that
  // scheduled them — so everything they read comes through refs.
  const valuesRef = useRef(values)
  const live = useRef({ rows, stage, reviewerId, disabled, onSaved })
  live.current = { rows, stage, reviewerId, disabled, onSaved }

  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const chains = useRef(new Map<string, Promise<unknown>>())
  // Edits made, and edits covered by the last successful save, per candidate.
  const edits = useRef(new Map<string, number>())
  const savedEdits = useRef(new Map<string, number>())
  const inFlight = useRef(0)

  function current(appId: string): DraftValues {
    const review = live.current.rows.find((r) => r.app.id === appId)?.review ?? null
    return valuesRef.current[appId] ?? fromReview(review)
  }

  function patchMeta(appId: string, patch: DraftMeta) {
    setMeta((prev) => ({ ...prev, [appId]: { ...prev[appId], ...patch } }))
  }

  function save(appId: string, submit: boolean): Promise<Review | null> {
    clearTimeout(timers.current.get(appId))
    timers.current.delete(appId)

    const previous = chains.current.get(appId) ?? Promise.resolve()
    const run = previous
      .catch(() => undefined)
      .then(async () => {
        const edit = edits.current.get(appId) ?? 0
        if (!submit && edit === (savedEdits.current.get(appId) ?? 0)) return null

        const draft = current(appId)
        if (isTooLong(draft)) {
          // Held rather than sent: the server would refuse it. The card already
          // shows the counter over the limit; a submit says why it didn't go.
          if (submit) {
            patchMeta(appId, { status: 'error', error: `Shorten the notes to ${NOTE_MAX_LENGTH.toLocaleString()} characters to submit.` })
            throw new Error('notes too long')
          }
          return null
        }

        const { stage, reviewerId } = live.current
        patchMeta(appId, { status: submit ? 'submitting' : 'saving', error: null })
        inFlight.current += 1
        try {
          const review = await saveReview({
            applicationId: appId,
            reviewerId,
            stage,
            scores: draft.scores,
            noteFields: draft.notes,
            submit,
          })
          savedEdits.current.set(appId, edit)
          patchMeta(appId, { status: 'saved', submittedAt: review.submitted_at })
          live.current.onSaved(review)
          if (submit) analytics.submitReview({ stage, score: average(draft.scores) })
          return review
        } catch (err) {
          patchMeta(appId, { status: 'error', error: err instanceof Error ? err.message : 'Could not save.' })
          throw err
        } finally {
          inFlight.current -= 1
        }
      })

    chains.current.set(appId, run)
    return run
  }

  const saveRef = useRef(save)
  saveRef.current = save

  function edit(appId: string, change: (v: DraftValues) => DraftValues) {
    if (live.current.disabled) return
    const next = change(current(appId))
    valuesRef.current = { ...valuesRef.current, [appId]: next }
    setValues(valuesRef.current)
    edits.current.set(appId, (edits.current.get(appId) ?? 0) + 1)

    clearTimeout(timers.current.get(appId))
    timers.current.set(
      appId,
      setTimeout(() => void saveRef.current(appId, false).catch(() => undefined), AUTOSAVE_MS),
    )
  }

  // Leaving the group (or the candidate) mid-sentence still saves the sentence.
  useEffect(() => {
    const pending = timers.current
    return () => {
      for (const appId of [...pending.keys()]) void saveRef.current(appId, false).catch(() => undefined)
    }
  }, [])

  // Closing the tab with an edit the server hasn't got would lose it; let the
  // browser ask. "Hasn't got" includes a save that failed, which leaves no
  // timer and nothing in flight — only the edit counts tell.
  useEffect(() => {
    function onBeforeUnload(event: BeforeUnloadEvent) {
      const unsaved = [...edits.current].some(([appId, n]) => n > (savedEdits.current.get(appId) ?? 0))
      if (unsaved || inFlight.current > 0) event.preventDefault()
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])

  function draft(appId: string): Draft {
    const review = rows.find((r) => r.app.id === appId)?.review ?? null
    const v = values[appId] ?? fromReview(review)
    const m = meta[appId] ?? {}
    return {
      ...v,
      status: m.status ?? 'idle',
      error: m.error ?? null,
      submittedAt: m.submittedAt ?? review?.submitted_at ?? null,
      started: review !== null || m.status === 'saved',
      ready: categoryIds.length > 0 && categoryIds.every((id) => typeof v.scores[id] === 'number'),
      tooLong: isTooLong(v),
    }
  }

  return {
    draft,
    setScore: (appId: string, categoryId: string, score: number | null) =>
      edit(appId, (v) => {
        const scores = { ...v.scores }
        if (score === null) delete scores[categoryId]
        else scores[categoryId] = score
        return { ...v, scores }
      }),
    setNote: (appId: string, fieldId: string, text: string) =>
      edit(appId, (v) => ({ ...v, notes: { ...v.notes, [fieldId]: text } })),
    /** Save now if anything is waiting — on leaving a notes box, say. */
    flush: (appId: string) => {
      if (timers.current.has(appId)) void save(appId, false).catch(() => undefined)
    },
    /** Try a failed save again. */
    retry: (appId: string) => void save(appId, false).catch(() => undefined),
    /** Submit one candidate. Resolves false on failure; the draft carries the error. */
    submit: (appId: string) =>
      save(appId, true).then(
        () => true,
        () => false,
      ),
  }
}
