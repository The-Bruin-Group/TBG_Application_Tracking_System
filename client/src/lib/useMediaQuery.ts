import { useCallback, useSyncExternalStore } from 'react'

/**
 * Subscribes to a CSS media query so a component can *render* one layout or the
 * other, rather than rendering both and hiding one with `display: none`.
 *
 * That distinction matters wherever the hidden branch is expensive: a
 * `hidden md:block` table next to a `block md:hidden` card list mounts every row
 * twice, and any virtualization on one side is paid back in full by the other.
 *
 * `useSyncExternalStore` rather than useState/useEffect so the first paint reads
 * the real viewport instead of flashing the desktop layout on a phone.
 */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof window === 'undefined' || !window.matchMedia) return () => {}
      const list = window.matchMedia(query)
      list.addEventListener('change', onChange)
      return () => list.removeEventListener('change', onChange)
    },
    [query],
  )

  const getSnapshot = useCallback(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false
    return window.matchMedia(query).matches
  }, [query])

  // Server snapshot: no viewport to measure, so report the desktop branch and
  // let the client's first commit correct it.
  return useSyncExternalStore(subscribe, getSnapshot, () => false)
}

/** Tailwind's `md` breakpoint, as the negative — true below 768px. */
export const MOBILE_QUERY = '(max-width: 767.98px)'

/** Below Tailwind's `xl`, where the sidebar leaves a table little room. */
export const COMPACT_QUERY = '(max-width: 1279.98px)'
