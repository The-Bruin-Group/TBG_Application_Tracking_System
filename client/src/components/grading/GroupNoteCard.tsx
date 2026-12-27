import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getMyGroupNote, saveMyGroupNote } from '../../api/groups'
import { createAutosave, type AutosaveStatus } from '../../lib/autosave'
import { NOTE_MAX_LENGTH } from '../../types'
import { Card } from '../ui'
import { NoteCounter } from './GradingPane'
import { AUTOSAVE_MS } from './useReviewDrafts'

// Both by grader and group, and both outliving the editor: text whose save
// failed as the grader left, shown again when they come back, and that save
// while it runs, so coming straight back doesn't load the text from before it.
const unsavedNotes = new Map<string, string>()
const leavingSaves = new Map<string, Promise<void>>()

/** The grader's own note on the whole group. Optional, and never part of submitting. */
export function GroupNoteCard({ userId, groupId, disabled }: { userId: string; groupId: string; disabled: boolean }) {
  const { data, isError, refetch } = useQuery({
    queryKey: ['my-group-note', userId, groupId],
    queryFn: async () => {
      await leavingSaves.get(`${userId}:${groupId}`)
      return getMyGroupNote(groupId)
    },
    // The editor below owns the text once it has loaded; a refetch can't. Not
    // kept after it closes, since the note may be edited on another device.
    staleTime: Infinity,
    gcTime: 0,
  })

  return (
    <Card className="px-4 py-3">
      {data !== undefined ? (
        <GroupNoteEditor key={`${userId}:${groupId}`} noteKey={`${userId}:${groupId}`} groupId={groupId} initial={data} disabled={disabled} />
      ) : (
        <p className="text-sm text-slate-500">
          {isError ? 'Could not load your group notes. ' : 'Loading group notes…'}
          {isError && (
            <button type="button" onClick={() => void refetch()} className="font-semibold underline underline-offset-2">
              Retry
            </button>
          )}
        </p>
      )}
    </Card>
  )
}

function GroupNoteEditor({
  noteKey,
  groupId,
  initial,
  disabled,
}: {
  noteKey: string
  groupId: string
  initial: string
  disabled: boolean
}) {
  const queryClient = useQueryClient()
  const [text, setText] = useState(() => unsavedNotes.get(noteKey) ?? initial)
  const [status, setStatus] = useState<AutosaveStatus>(() => (unsavedNotes.has(noteKey) ? 'error' : 'idle'))
  const tooLong = text.length > NOTE_MAX_LENGTH

  const [autosave] = useState(() =>
    createAutosave({
      delay: AUTOSAVE_MS,
      onStatus: setStatus,
      unsaved: unsavedNotes.get(noteKey),
      save: async (next) => {
        // Refused by the server anyway; the counter already says why.
        if (next.length > NOTE_MAX_LENGTH) throw new Error('too long')
        await saveMyGroupNote(groupId, next)
        unsavedNotes.delete(noteKey)
        void queryClient.invalidateQueries({ queryKey: ['group-notes'] })
      },
    }),
  )

  // Leaving mid-sentence still saves the sentence. If that fails, keep the text
  // for when they come back.
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      const leaving = autosave.flush().then(() => {
        if (!mounted.current && autosave.unsaved()) unsavedNotes.set(noteKey, autosave.text())
      })
      leavingSaves.set(noteKey, leaving)
    }
  }, [autosave, noteKey])

  useEffect(() => {
    function onBeforeUnload(event: BeforeUnloadEvent) {
      if (autosave.unsaved() || unsavedNotes.size > 0) event.preventDefault()
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [autosave])

  return (
    <>
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor="group-note" className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          Group notes
        </label>
        <NoteCounter length={text.length} id="group-note-count" />
      </div>
      <textarea
        id="group-note"
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          autosave.edit(e.target.value)
        }}
        onBlur={() => void autosave.flush()}
        disabled={disabled}
        aria-invalid={tooLong}
        aria-describedby="group-note-count"
        rows={3}
        placeholder="How did the group work together as a whole?"
        className={`mt-1.5 block max-h-80 min-h-20 w-full resize-y rounded-lg border px-3 py-2 text-sm outline-none [field-sizing:content] placeholder:text-slate-400 focus:ring-1 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-500 ${
          tooLong
            ? 'border-danger focus:border-danger focus:ring-danger'
            : 'border-slate-300 focus:border-bruin-500 focus:ring-bruin-500'
        }`}
      />
      <p
        aria-live="polite"
        className={`mt-1.5 text-xs ${tooLong || status === 'error' ? 'text-danger-fg' : 'text-slate-500'}`}
      >
        {tooLong
          ? `Over ${NOTE_MAX_LENGTH.toLocaleString()} characters. Shorten it to save.`
          : status === 'saving'
            ? 'Saving…'
            : status === 'saved'
              ? 'Saved'
              : status === 'error'
                ? 'Could not save.'
                : 'Optional. Saves as you go. Only you and admins can read it.'}
        {status === 'error' && !tooLong && (
          <button
            type="button"
            onClick={() => void autosave.flush()}
            className="ml-1.5 font-semibold underline underline-offset-2"
          >
            Retry
          </button>
        )}
      </p>
    </>
  )
}
