import { useCallback, useEffect, useState } from 'react'

/**
 * Minimal fetch-on-mount hook for loading async data with reactive dependencies.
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

  // setData patches the loaded value in place. A refetch sets `loading`, and
  // screens that show a spinner while loading unmount everything under it —
  // fine for a first load, not for folding in one saved row.
  return { data, loading, error, refetch: () => setNonce((n) => n + 1), setData }
}
