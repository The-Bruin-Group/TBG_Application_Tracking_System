import { useEffect, useRef, useState } from 'react'
import { listReviewsForReviewer, saveReview } from '../../api/reviews'
import { isStale } from '../../lib/api'
import { analytics } from '../../lib/analytics'
import {
  draftKey,
  hasHeldDrafts,
  heldDraft,
  holdDraft,
  markHeldFailed,
  releaseDraft,
  type DraftValues,
} from '../../lib/heldDrafts'
import type { Application, Review, Stage } from '../../types'
import { NOTE_MAX_LENGTH } from '../../types'

/** Quiet time after the last keystroke or click before a draft saves itself. */
export const AUTOSAVE_MS = 1500

export type SaveStatus = 'idle' | 'saving' | 'submitting' | 'saved' | 'error'

interface DraftMeta {
  status?: SaveStatus
  error?: string | null
  stale?: boolean
  submittedAt?: string | null
  submitFailed?: boolean
}

/** One candidate's review as the grader is editing it. */
export interface Draft extends DraftValues {
  status: SaveStatus
  error: string | null
  /** Saved from another device since: nothing saves until the grader picks a version. */
  stale: boolean
  submittedAt: string | null
  /** They pressed Submit and it failed, so a draft saved since must not read as submitted. */
  submitFailed: boolean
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

/**
 * The last save queued per review. Outside the hook because the editor remounts
 * per candidate: coming straight back must queue behind the save that ran on
 * the way out, or that older text could land last.
 */
const chains = new Map<string, Promise<unknown>>()

/**
 * The updated_at that each review's edits started from, which every save sends so
 * the server can refuse one that is out of date. Outside the hook with `chains`:
 * a save finishing after its editor closed still moves it on, so coming back
 * doesn't clash with the grader's own save.
 */
const versions = new Map<string, string | null>()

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
 * Edits still unsaved when it unmounts are held (lib/heldDrafts.ts), and tried
 * again the next time that candidate is opened.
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
  const [restored] = useState(() => {
    const found: Record<string, DraftValues> = {}
    for (const { app } of rows) {
      const draft = heldDraft({ reviewerId, stage, appId: app.id })
      if (draft) found[app.id] = draft
    }
    return found
  })
  const [values, setValues] = useState(restored)
  const [meta, setMeta] = useState<Record<string, DraftMeta>>({})
  const metaRef = useRef(meta)
  metaRef.current = meta

  // Saves run from timers and chained promises, long after the render that
  // scheduled them — so everything they read comes through refs.
  const valuesRef = useRef(values)
  const live = useRef({ rows, stage, reviewerId, disabled, onSaved })
  live.current = { rows, stage, reviewerId, disabled, onSaved }

  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  // Edits made, and edits covered by the last successful save, per candidate.
  const edits = useRef(new Map(Object.keys(restored).map((appId) => [appId, 1])))
  const savedEdits = useRef(new Map<string, number>())
  const inFlight = useRef(0)

  function current(appId: string): DraftValues {
    const review = live.current.rows.find((r) => r.app.id === appId)?.review ?? null
    return valuesRef.current[appId] ?? fromReview(review)
  }

  const isUnsaved = (appId: string) =>
    (edits.current.get(appId) ?? 0) > (savedEdits.current.get(appId) ?? 0)

  function patchMeta(appId: string, patch: DraftMeta) {
    setMeta((prev) => ({ ...prev, [appId]: { ...prev[appId], ...patch } }))
  }

  /** The first edit starts from the review on screen, so from its version. */
  function start(appId: string) {
    if (valuesRef.current[appId]) return
    const { rows, stage, reviewerId } = live.current
    const review = rows.find((r) => r.app.id === appId)?.review
    versions.set(draftKey({ reviewerId, stage, appId }), review?.updated_at ?? null)
  }

  function save(appId: string, submit: boolean): Promise<Review | null> {
    clearTimeout(timers.current.get(appId))
    timers.current.delete(appId)

    const { stage, reviewerId } = live.current
    const owner = { reviewerId, stage, appId }
    const previous = chains.get(draftKey(owner)) ?? Promise.resolve()
    const run = previous
      .catch(() => undefined)
      .then(async () => {
        const edit = edits.current.get(appId) ?? 0
        if (!submit && edit === (savedEdits.current.get(appId) ?? 0)) return null

        start(appId)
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

        patchMeta(appId, { status: submit ? 'submitting' : 'saving', error: null, stale: false })
        inFlight.current += 1
        try {
          const review = await saveReview({
            applicationId: appId,
            reviewerId,
            stage,
            scores: draft.scores,
            noteFields: draft.notes,
            submit,
            seen_updated_at: versions.get(draftKey(owner)) ?? null,
          })
          versions.set(draftKey(owner), review.updated_at ?? null)
          savedEdits.current.set(appId, edit)
          releaseDraft(owner, draft)
          releaseDraft(owner, restored[appId])
          patchMeta(appId, { status: 'saved', submittedAt: review.submitted_at })
          live.current.onSaved(review)
          if (submit) analytics.submitReview({ stage, score: average(draft.scores) })
          return review
        } catch (err) {
          patchMeta(appId, { status: 'error', error: err instanceof Error ? err.message : 'Could not save.', stale: isStale(err), ...(submit && { submitFailed: true }) })
          throw err
        } finally {
          inFlight.current -= 1
        }
      })

    chains.set(draftKey(owner), run)
    return run
  }

  const saveRef = useRef(save)
  saveRef.current = save

  /** Try a failed save again, as a draft: submitting is only ever the grader's own press. */
  function retry(appId: string) {
    // Only the submit failed; the draft itself is already on the server.
    if (!isUnsaved(appId)) patchMeta(appId, { status: 'saved', error: null })
    else void save(appId, false).catch(() => undefined)
  }
  const retryRef = useRef(retry)
  retryRef.current = retry

  // Whatever failed offline saves by itself once there is a connection. Not over
  // a newer version from another device: the grader is being asked about that.
  useEffect(() => {
    function onOnline() {
      if (live.current.disabled) return
      for (const [appId, m] of Object.entries(metaRef.current)) {
        if (m.status === 'error' && !m.stale) retryRef.current(appId)
      }
    }
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
  }, [])

  function edit(appId: string, change: (v: DraftValues) => DraftValues) {
    if (live.current.disabled) return
    start(appId)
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

  // Leaving the group (or the candidate) mid-sentence still saves the sentence,
  // and tries once more to save anything that failed. Held until the server has
  // it, so a failure here is not the end of the text.
  const leaveRef = useRef(() => {})
  leaveRef.current = () => {
    const { rows, stage, reviewerId } = live.current
    for (const { app } of rows) {
      const draft = valuesRef.current[app.id]
      if (!draft || !isUnsaved(app.id)) continue
      const owner = { reviewerId, stage, appId: app.id }
      holdDraft(owner, app.full_name, draft)
      void save(app.id, false)
        .catch(() => undefined)
        .then(() => {
          if (isUnsaved(app.id)) markHeldFailed(owner, draft)
        })
    }
  }
  useEffect(() => {
    if (!live.current.disabled) {
      for (const appId of Object.keys(restored)) void saveRef.current(appId, false).catch(() => undefined)
    }
    return () => leaveRef.current()
  }, [restored])

  // Closing the tab with an edit the server hasn't got would lose it; let the
  // browser ask. "Hasn't got" includes a save that failed, which leaves no
  // timer and nothing in flight — only the edit counts tell.
  useEffect(() => {
    function onBeforeUnload(event: BeforeUnloadEvent) {
      const unsaved = [...edits.current.keys()].some(isUnsaved)
      if (unsaved || inFlight.current > 0 || hasHeldDrafts()) event.preventDefault()
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])

  /** After a save from another device: take that version, or save this one over it. */
  async function settle(appId: string, keep: 'theirs' | 'mine') {
    const { stage, reviewerId } = live.current
    const owner = { reviewerId, stage, appId }
    clearTimeout(timers.current.get(appId))
    timers.current.delete(appId)
    try {
      const latest = (await listReviewsForReviewer(reviewerId, stage)).find((r) => r.application_id === appId)
      versions.set(draftKey(owner), latest?.updated_at ?? null)
      if (keep === 'mine') {
        // Counted as an edit, or a submit that changed nothing would have nothing to save.
        valuesRef.current = { ...valuesRef.current, [appId]: current(appId) }
        setValues(valuesRef.current)
        edits.current.set(appId, (edits.current.get(appId) ?? 0) + 1)
        if (latest?.submitted_at) patchMeta(appId, { submittedAt: latest.submitted_at })
        await save(appId, false).catch(() => undefined)
        return
      }
      releaseDraft(owner, heldDraft(owner))
      valuesRef.current = { ...valuesRef.current, [appId]: fromReview(latest ?? null) }
      setValues(valuesRef.current)
      savedEdits.current.set(appId, edits.current.get(appId) ?? 0)
      patchMeta(appId, { status: 'saved', error: null, stale: false, submittedAt: latest?.submitted_at ?? null })
      if (latest) live.current.onSaved(latest)
    } catch {
      patchMeta(appId, { status: 'error', error: 'Could not load the other version. Try again.', stale: true })
    }
  }

  function draft(appId: string): Draft {
    const review = rows.find((r) => r.app.id === appId)?.review ?? null
    const v = values[appId] ?? fromReview(review)
    const m = meta[appId] ?? {}
    return {
      ...v,
      status: m.status ?? 'idle',
      error: m.error ?? null,
      stale: m.stale ?? false,
      submittedAt: m.submittedAt ?? review?.submitted_at ?? null,
      submitFailed: m.submitFailed ?? false,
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
    retry,
    settle: (appId: string, keep: 'theirs' | 'mine') => void settle(appId, keep),
    /** Submit one candidate. Resolves false on failure; the draft carries the error. */
    submit: (appId: string) =>
      save(appId, true).then(
        () => true,
        () => false,
      ),
  }
}
