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

  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    run()
      .then((result) => {
        if (cancelled) return
        setData(result)
        setLoading(false)
      })
      // Without this a rejected request left `loading` true forever, so the
      // screen showed a spinner that never resolved and said nothing about why.
      .catch((err: unknown) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : 'Something went wrong.')
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [run, nonce])

  return { data, loading, error, refetch: () => setNonce((n) => n + 1) }
}
