import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { WordFrequency } from './wordCloud'

/** The words themselves, or why there are none to show yet. */
export type Keywords = WordFrequency[] | 'loading' | 'failed'

/**
 * Keywords from one candidate's notes, weighed against everyone else's
 * (`corpus`). Pass null for `notes` on a screen that won't show them.
 *
 * The code that finds them carries a language library bigger than the screens
 * that use it, so it is fetched on its own and never holds the screen up.
 */
export function useKeywords(notes: string[] | null, corpus: string[][]): Keywords {
  const { data: code, isError } = useQuery({
    queryKey: ['word-cloud-code'],
    queryFn: () => import('./wordCloud'),
    enabled: notes !== null,
    staleTime: Infinity,
    gcTime: Infinity,
  })
  return useMemo(() => {
    if (!notes?.length) return []
    if (code) return code.extractKeywords(notes, { corpus, pos: true, sentiment: true })
    return isError ? 'failed' : 'loading'
  }, [notes, corpus, code, isError])
}
