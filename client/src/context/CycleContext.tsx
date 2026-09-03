import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { supabase } from '../lib/supabase'
import { removeDocuments } from '../lib/documents'
import { useSession } from './SessionContext'
import type { Cycle, Season, Stage, RoundPhase } from '../types'
import { STAGE_ORDER } from '../types'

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
  target_class_size: number
  activate: boolean
}

interface CycleValue {
  /** The cycle currently being viewed. */
  cycle: Cycle | null
  /** The cycle the club is running. */
  activeCycle: Cycle | null
  cycles: Cycle[]
  loading: boolean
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

const CYCLE_COLUMNS =
  'id, name, season, year, is_active, current_stage, current_phase, applications_open_at, applications_close_at, round_started_at, round_ends_at, decisions_release_at, target_class_size, field_config'

export function CycleProvider({ children }: { children: ReactNode }) {
  const { user } = useSession()
  const [cycles, setCycles] = useState<Cycle[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(
    () => localStorage.getItem(SELECTED_KEY),
  )
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const refetch = useCallback(async () => {
    const { data, error } = await supabase
      .from('cycles')
      .select(CYCLE_COLUMNS)
      .order('year', { ascending: false })
      .order('season', { ascending: false })

    if (error) {
      setError(error.message)
      setCycles([])
    } else {
      setError(null)
      setCycles((data ?? []) as Cycle[])
    }
    setLoading(false)
  }, [])

  // Cycles are readable only when signed in, so wait for a session rather than
  // firing a request that is guaranteed to come back empty.
  useEffect(() => {
    if (!user) {
      setCycles([])
      setLoading(false)
      return
    }
    void refetch()
  }, [user, refetch])

  const activeCycle = useMemo(() => cycles.find((c) => c.is_active) ?? null, [cycles])

  // Fall back to the active cycle whenever the stored selection is gone — a
  // deleted cycle, a new browser, or a first visit.
  const cycle = useMemo(() => {
    if (cycles.length === 0) return null
    return cycles.find((c) => c.id === selectedId) ?? activeCycle ?? cycles[0]
  }, [cycles, selectedId, activeCycle])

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
        const { data, error } = await supabase.rpc('create_cycle', {
          p_name: input.name,
          p_season: input.season,
          p_year: input.year,
          p_applications_open_at: input.applications_open_at,
          p_applications_close_at: input.applications_close_at,
          p_decisions_release_at: input.decisions_release_at,
          p_target_class_size: input.target_class_size,
          p_activate: input.activate,
        })
        if (error) return { error: error.message }
        await refetch()
        // Land the admin in what they just made.
        if (data?.id) selectCycle(data.id as string)
        return { error: null }
      },

      activateCycle: async (id) => {
        const { error } = await supabase.rpc('activate_cycle', { p_cycle: id })
        if (error) return { error: error.message }
        await refetch()
        return { error: null }
      },

      closeCycle: async (id) => {
        try {
          const { error: rpcErr } = await supabase.rpc('close_cycle', { p_cycle: id })
          if (!rpcErr) {
            await refetch()
            return { error: null }
          }
        } catch (_err) {
          // Fall back to direct table update
        }
        const { error } = await supabase
          .from('cycles')
          .update({ is_active: false })
          .eq('id', id)
        if (error) return { error: error.message }
        await refetch()
        return { error: null }
      },

      // Hard delete. Always through the RPC — it also purges storage and orders
      // the cascade safely — so there is no direct-table fallback like closeCycle.
      deleteCycle: async (id) => {
        const { data, error } = await supabase.rpc('delete_cycle', { p_cycle: id })
        if (error) return { error: error.message }
        // The RPC deleted the DB rows and returned the cohort's document paths.
        // The blobs themselves must be removed through the Storage API — Supabase
        // rejects direct SQL deletes on storage.objects.
        const paths = (data as { storage_paths?: string[] } | null)?.storage_paths ?? []
        const { error: rmError } = await removeDocuments(paths)
        await refetch()
        if (rmError) {
          return { error: `Cycle deleted, but some document files could not be removed: ${rmError}` }
        }
        return { error: null }
      },

      setStage: async (stage) => {
        if (!cycle) return { error: 'No cycle selected.' }
        const { error } = await supabase
          .from('cycles')
          .update({ current_stage: stage })
          .eq('id', cycle.id)
        if (error) return { error: error.message }
        await refetch()
        return { error: null }
      },

      advance: async () => {
        if (!cycle) return { error: 'No cycle selected.' }
        const next = STAGE_ORDER[STAGE_ORDER.indexOf(cycle.current_stage) + 1]
        if (!next) return { error: null }
        const { error } = await supabase
          .from('cycles')
          .update({ current_stage: next })
          .eq('id', cycle.id)
        if (error) return { error: error.message }
        await refetch()
        return { error: null }
      },

      setPhase: async (phase) => {
        if (!cycle) return { error: 'No cycle selected.' }
        const { error } = await supabase
          .from('cycles')
          .update({ current_phase: phase })
          .eq('id', cycle.id)
        if (error) return { error: error.message }
        await refetch()
        return { error: null }
      },

      refetch,
    }),
    [cycle, activeCycle, cycles, loading, error, selectCycle, refetch],
  )

  return <CycleContext.Provider value={value}>{children}</CycleContext.Provider>
}

export function useCycle(): CycleValue {
  const ctx = useContext(CycleContext)
  if (!ctx) throw new Error('useCycle must be used inside <CycleProvider>')
  return ctx
}
