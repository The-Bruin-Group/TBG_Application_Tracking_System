import { useCallback, useState } from 'react'
import type { Stage } from '../types'
import { flagsKey, readFlags, writeFlags } from '../lib/deliberationFlags'

/**
 * The deliberation screen's candidate flags, saved per browser.
 *
 * Same shape as usePersistedToggle, one step up: a set rather than a boolean,
 * and the key moves when the cycle or the round does. The key is part of state
 * so a stage change re-reads storage during the render that needs it, rather
 * than in an effect that would paint the previous round's flags first.
 *
 * `cycleId` is undefined on the first paint, while the cycle is still loading.
 * Flags are held in memory until it arrives — writing under a key naming
 * `undefined` would strand them where the real key never looks.
 */
export function useCandidateFlags(cycleId: string | undefined, stage: Stage) {
  const key = cycleId ? flagsKey(cycleId, stage) : null

  const [state, setState] = useState<{ key: string | null; flags: Set<string> }>(() => ({
    key,
    flags: key ? readFlags(key) : new Set(),
  }))

  // Derived during render, not in an effect: on the first render after a round
  // change the stored flags are already the right ones to draw.
  const flags = state.key === key ? state.flags : key ? readFlags(key) : new Set<string>()
  if (state.key !== key) setState({ key, flags })

  const toggleFlag = useCallback(
    (appId: string) => {
      setState((prev) => {
        const next = new Set(prev.flags)
        if (next.has(appId)) next.delete(appId)
        else next.add(appId)
        if (prev.key) writeFlags(prev.key, next)
        return { key: prev.key, flags: next }
      })
    },
    [],
  )

  /** Clears the whole round — the escape hatch for a roster that ends up all flagged. */
  const clearFlags = useCallback(() => {
    setState((prev) => {
      if (prev.key) writeFlags(prev.key, new Set())
      return { key: prev.key, flags: new Set() }
    })
  }, [])

  return { flags, toggleFlag, clearFlags }
}
