import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { advanceCycle, getCycle, setCycleStage } from '../mock/api'
import type { Cycle, Stage } from '../types'

/**
 * Single source of truth for the active cycle.
 *
 * Before this, every screen called `useAsync(getCycle)` on its own, so a stage
 * change made on the Cycles page never reached the sidebar or header — each held
 * a private copy and only a full reload resynced them. Routing all reads and
 * mutations through one provider means every consumer re-renders together.
 *
 * When the real API lands, this is the seam where TanStack Query's cache would
 * take over; the `useCycle` shape stays the same.
 */

interface CycleValue {
  cycle: Cycle | null
  loading: boolean
  /** Jump the whole club to a specific round. */
  setStage: (stage: Stage) => Promise<void>
  /** Move to the next round in order (no-op on the last). */
  advance: () => Promise<void>
  refetch: () => Promise<void>
}

const CycleContext = createContext<CycleValue | null>(null)

export function CycleProvider({ children }: { children: ReactNode }) {
  const [cycle, setCycle] = useState<Cycle | null>(null)
  const [loading, setLoading] = useState(true)

  const refetch = useCallback(async () => {
    const next = await getCycle()
    setCycle(next)
    setLoading(false)
  }, [])

  useEffect(() => {
    let cancelled = false
    getCycle().then((next) => {
      if (cancelled) return
      setCycle(next)
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [])

  const value = useMemo<CycleValue>(
    () => ({
      cycle,
      loading,
      // The mock API returns the updated cycle, so we set it directly rather
      // than firing a second read.
      setStage: async (stage) => setCycle(await setCycleStage(stage)),
      advance: async () => setCycle(await advanceCycle()),
      refetch,
    }),
    [cycle, loading, refetch],
  )

  return <CycleContext.Provider value={value}>{children}</CycleContext.Provider>
}

export function useCycle(): CycleValue {
  const ctx = useContext(CycleContext)
  if (!ctx) throw new Error('useCycle must be used inside <CycleProvider>')
  return ctx
}
