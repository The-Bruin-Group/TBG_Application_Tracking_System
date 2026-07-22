import { useCallback, useEffect, useState } from 'react'

/**
 * Minimal fetch-on-mount hook. Enough for mock data; when the real API lands
 * this is the seam where TanStack Query would slot in.
 */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(true)

  // The caller controls invalidation through `deps`, same contract as useEffect.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(fn, deps)

  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    run().then((result) => {
      if (cancelled) return
      setData(result)
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [run, nonce])

  return { data, loading, refetch: () => setNonce((n) => n + 1) }
}
