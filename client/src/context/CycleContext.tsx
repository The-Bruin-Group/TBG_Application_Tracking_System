import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiDelete, apiPatch, apiPost, isStale } from '../lib/api'
import { cyclesQuery } from '../lib/queries'
import { useSession } from './SessionContext'
import type { Cycle, Season, Stage, RoundPhase } from '../types'
import { COHORT_STAGES } from '../types'

/**
 * Cycles, and which one you are looking at.
 *
 * Two different ideas that used to be one:
 *
 *   - `activeCycle` is the cycle the club is running. One at a time, enforced by
 *     the database. It decides what applicants see and which round reviewers
 *     grade.
 *   - `cycle` is the cycle *you* are looking at. Usually the active one, but an
 *     admin can page back to last year without disturbing anyone else.
 *
 * Everything downstream reads `cycle`, so a screen written before cycles were
 * switchable keeps working — it just follows the selection now.
 */

export interface NewCycleInput {
  name: string
  season: Season
  year: number
  applications_open_at: string
  applications_close_at: string
  decisions_release_at: string | null
  activate: boolean
}

interface CycleValue {
  /** The cycle currently being viewed. */
  cycle: Cycle | null
  /** The cycle the club is running. */
  activeCycle: Cycle | null
  cycles: Cycle[]
  /** Not fetched yet, so an empty list doesn't mean there are none. */
  loading: boolean
  /** Why the last load failed. The cycles from the one before it are kept. */
  error: string | null
  selectCycle: (id: string) => void
  createCycle: (input: NewCycleInput) => Promise<{ error: string | null }>
  activateCycle: (id: string) => Promise<{ error: string | null }>
  closeCycle: (id: string) => Promise<{ error: string | null }>
  /** Permanently delete a cycle and everything scoped to it. Admin, non-live only. */
  deleteCycle: (id: string) => Promise<{ error: string | null }>
  /** Jump the viewed cycle to a specific round. */
  setStage: (stage: Stage) => Promise<{ error: string | null }>
  /** Move to the next round in order (no-op on the last). */
  advance: () => Promise<{ error: string | null }>
  /** Change the phase of the current round. */
  setPhase: (phase: RoundPhase) => Promise<{ error: string | null }>
  refetch: () => Promise<void>
}

const CycleContext = createContext<CycleValue | null>(null)

const SELECTED_KEY = 'tbg.selectedCycleId'
const NO_CYCLES: Cycle[] = []

/** Where the page shows the cycle, so a change is refused if someone has moved it since. */
const seen = ({ current_stage, current_phase }: Cycle) => ({ current_stage, current_phase })

export function CycleProvider({ children }: { children: ReactNode }) {
  const { user, role } = useSession()
  const [selectedId, setSelectedId] = useState<string | null>(
    () => localStorage.getItem(SELECTED_KEY),
  )

  // Readable only when signed in. A failed reload keeps the list it had.
  const {
    data: cycles = NO_CYCLES,
    isPending,
    error: loadError,
    refetch: reload,
  } = useQuery({
    ...cyclesQuery(user?.id, role),
    enabled: !!user,
  })
  const loading = !!user && isPending
  const error = loadError ? message(loadError) : null
  const refetch = useCallback(async () => {
    await reload()
  }, [reload])

  const activeCycle = useMemo(() => cycles.find((c) => c.is_active) ?? null, [cycles])

  // Fall back to the active cycle whenever the stored selection is gone — a
  // deleted cycle, a new browser, or a first visit.
  const cycle = useMemo(() => {
    if (cycles.length === 0) return null
    return cycles.find((c) => c.id === selectedId) ?? activeCycle ?? cycles[0]
  }, [cycles, selectedId, activeCycle])

  /** Run one admin action, then reload the list; the result is what the screens expect. */
  const act = useCallback(
    async (call: () => Promise<unknown>): Promise<{ error: string | null }> => {
      try {
        await call()
      } catch (err) {
        // Show where the cycle really is, not just that the page was wrong.
        if (isStale(err)) await refetch()
        return { error: message(err) }
      }
      await refetch()
      return { error: null }
    },
    [refetch],
  )

  const selectCycle = useCallback((id: string) => {
    setSelectedId(id)
    localStorage.setItem(SELECTED_KEY, id)
  }, [])

  const value = useMemo<CycleValue>(
    () => ({
      cycle,
      activeCycle,
      cycles,
      loading,
      error,
      selectCycle,

      createCycle: async (input) => {
        try {
          const created = await apiPost<{ id: string }>('/api/cycles', input)
          await refetch()
          // Land the admin in what they just made.
          if (created?.id) selectCycle(created.id)
          return { error: null }
        } catch (err) {
          return { error: message(err) }
        }
      },

      activateCycle: (id) => act(() => apiPost(`/api/cycles/${id}/activate`)),

      closeCycle: (id) => act(() => apiPost(`/api/cycles/${id}/close`)),

      // Hard delete. The Worker deletes the rows and then the cohort's document
      // files, so closing the tab mid-way can no longer orphan them.
      deleteCycle: async (id) => {
        try {
          const { unremoved_files } = await apiDelete<{ unremoved_files: number }>(`/api/cycles/${id}`)
          await refetch()
          if (unremoved_files > 0) {
            return { error: `Cycle deleted, but ${unremoved_files} document file(s) could not be removed.` }
          }
          return { error: null }
        } catch (err) {
          return { error: message(err) }
        }
      },

      setStage: (stage) => {
        if (!cycle) return Promise.resolve({ error: 'No cycle selected.' })
        return act(() => apiPatch(`/api/cycles/${cycle.id}`, { current_stage: stage, seen: seen(cycle) }))
      },

      advance: async () => {
        if (!cycle) return { error: 'No cycle selected.' }
        const next = COHORT_STAGES[COHORT_STAGES.indexOf(cycle.current_stage) + 1]
        if (!next) return { error: null }
        return act(() => apiPatch(`/api/cycles/${cycle.id}`, { current_stage: next, seen: seen(cycle) }))
      },

      setPhase: (phase) => {
        if (!cycle) return Promise.resolve({ error: 'No cycle selected.' })
        return act(() => apiPatch(`/api/cycles/${cycle.id}`, { current_phase: phase, seen: seen(cycle) }))
      },

      refetch,
    }),
    [cycle, activeCycle, cycles, loading, error, selectCycle, refetch, act],
  )

  return <CycleContext.Provider value={value}>{children}</CycleContext.Provider>
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : 'Something went wrong.'
}

export function useCycle(): CycleValue {
  const ctx = useContext(CycleContext)
  if (!ctx) throw new Error('useCycle must be used inside <CycleProvider>')
  return ctx
}
