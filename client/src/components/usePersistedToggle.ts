import { useState } from 'react'

/** The saved value, or the default when nothing is stored or storage throws. */
export function readPersistedToggle(key: string, getDefault: () => boolean): boolean {
  try {
    const saved = localStorage.getItem(key)
    if (saved !== null) return saved === 'true'
  } catch {
    // fall through to the default
  }
  return getDefault()
}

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
  const [value, setValue] = useState(() => readPersistedToggle(key, getDefault))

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

/**
 * A one-way flag saved per browser: false until something sets it, then false
 * no longer. Same storage guards as the toggle above, different semantics.
 *
 * A toggle is the wrong shape for "this has happened once". Flipping is
 * reversible, so a second call quietly undoes the first, and a latch that can
 * be un-latched by a stray re-render is not a latch. `set` is idempotent, so
 * calling it twice costs a redundant write and nothing else.
 */
export function usePersistedLatch(key: string) {
  const [latched, setLatched] = useState(() => {
    try {
      return localStorage.getItem(key) === 'true'
    } catch {
      // Storage unavailable: the latch holds for this visit only.
      return false
    }
  })

  function set() {
    setLatched(true)
    try {
      localStorage.setItem(key, 'true')
    } catch {
      // Still latched in memory, it just won't outlive the tab.
    }
  }

  return [latched, set] as const
}
