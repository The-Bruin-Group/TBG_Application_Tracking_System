export type AutosaveStatus = 'idle' | 'saving' | 'saved' | 'error'

/**
 * Save one piece of text `delay` ms after its last edit. Saves run one at a
 * time, each sending the latest text, so a slow early save can't land on top of
 * a later one. A failed save stays unsaved until the next edit or flush, and so
 * does `unsaved`, text left over from an earlier editor.
 */
export function createAutosave({
  save,
  delay,
  onStatus,
  unsaved,
}: {
  save: (text: string) => Promise<unknown>
  delay: number
  onStatus: (status: AutosaveStatus) => void
  unsaved?: string
}) {
  let latest = unsaved ?? ''
  let edits = unsaved === undefined ? 0 : 1
  let savedEdits = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let chain: Promise<void> = Promise.resolve()

  function flush(): Promise<void> {
    clearTimeout(timer)
    chain = chain.then(async () => {
      if (edits === savedEdits) return
      const sending = edits
      onStatus('saving')
      try {
        await save(latest)
        savedEdits = sending
        onStatus('saved')
      } catch {
        onStatus('error')
      }
    })
    return chain
  }

  return {
    edit(text: string) {
      latest = text
      edits += 1
      clearTimeout(timer)
      timer = setTimeout(() => void flush(), delay)
    },
    flush,
    unsaved: () => edits !== savedEdits,
    text: () => latest,
  }
}
