import { useState } from 'react'

/**
 * A boolean saved per browser.
 *
 * Storage can throw (private mode, blocked site data) and can come back empty,
 * so every read and write is guarded and the only failure mode is falling back
 * to the default — the toggle still works for the visit, it just doesn't
 * outlive it. `getDefault` is a function because some callers decide from the
 * viewport, which must not be read during module evaluation.
 */
export function usePersistedToggle(key: string, getDefault: () => boolean) {
  const [value, setValue] = useState(() => {
    try {
      const saved = localStorage.getItem(key)
      if (saved !== null) return saved === 'true'
    } catch {
      // fall through to the default
    }
    return getDefault()
  })

  function toggle() {
    setValue((prev) => {
      const next = !prev
      try {
        localStorage.setItem(key, String(next))
      } catch {
        // the toggle still works for this visit
      }
      return next
    })
  }

  return [value, toggle] as const
}
