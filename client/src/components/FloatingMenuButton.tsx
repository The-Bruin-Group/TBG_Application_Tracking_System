import { useRef, useState, type UIEvent } from 'react'
import { MenuIcon } from './icons'

/**
 * Hide on scroll down, show on scroll up — the way a phone browser's address
 * bar behaves — for the floating menu button. Hidden is remembered against
 * `path`, so moving to another page always starts with the button showing.
 *
 * Hand `onScroll` to the element that scrolls (AppLayout's <main>); `reveal`
 * brings the button back, e.g. when it takes keyboard focus while slid away.
 */
export function useHideOnScroll(enabled: boolean, path: string) {
  const [hiddenAt, setHiddenAt] = useState<string | null>(null)
  const hidden = enabled && hiddenAt === path
  const lastTop = useRef(0)

  function onScroll(event: UIEvent<HTMLElement>) {
    if (!enabled) return
    const top = event.currentTarget.scrollTop
    const delta = top - lastTop.current
    // Ignore jitter, but let a slow scroll's small steps add up.
    if (Math.abs(delta) < 4) return
    lastTop.current = top
    // Any real move down hides it, before the page's title slides under it; any
    // real move up returns it.
    if (delta > 0 && top > 0) {
      if (!hidden) setHiddenAt(path)
    } else if (delta < 0 && hidden) {
      setHiddenAt(null)
    }
  }

  return { hidden, onScroll, reveal: () => setHiddenAt(null) }
}

/**
 * The phone menu button. It floats over the page's top-left corner instead of
 * taking a bar of its own (there was once a 64px bar on every screen, then a
 * slot screens put controls in), clear of the notch and rounded corners, and
 * under every drawer and sheet (z-40 to their z-50).
 *
 * It slides away while the page scrolls down so it never sits on top of
 * something a page pins to the top — the compare screen's Candidate 1 | 2
 * tabs — for longer than it has to.
 */
export function FloatingMenuButton({
  hidden,
  expanded,
  onClick,
  onReveal,
}: {
  hidden: boolean
  expanded: boolean
  onClick: () => void
  /** Called when it takes focus, so a keyboard user never tabs onto it unseen. */
  onReveal: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      onFocus={onReveal}
      aria-label="Open navigation"
      aria-expanded={expanded}
      className={`fixed left-[max(0.75rem,env(safe-area-inset-left))] top-[max(0.75rem,env(safe-area-inset-top))] z-40 flex h-11 w-11 items-center justify-center rounded-full border border-slate-200 bg-white/95 text-slate-700 shadow-md backdrop-blur-sm motion-safe:transition-transform motion-safe:duration-200 md:hidden ${
        hidden ? 'pointer-events-none -translate-y-20' : ''
      }`}
    >
      <MenuIcon className="h-5 w-5" />
    </button>
  )
}
