import { useEffect, useRef, useState } from 'react'
import { useBodyScrollLock } from '../lib/useBodyScrollLock'
import { shouldShowEarnedEgg } from '../lib/easterEgg'
import { usePersistedLatch } from './usePersistedToggle'

/** The decorated egg, sized by the caller. */
function EggMark({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 100 120" className={className}>
      <path
        d="M 50 0 C 15 0 0 50 0 80 C 0 110 20 120 50 120 C 80 120 100 110 100 80 C 100 50 85 0 50 0 Z"
        fill="currentColor"
      />
      <path d="M 0 60 Q 25 80 50 60 T 100 60" fill="none" className="stroke-bruin-300" strokeWidth="6" />
      <path d="M 0 80 Q 25 100 50 80 T 100 80" fill="none" className="stroke-bruin-300" strokeWidth="6" />
    </svg>
  )
}

/**
 * What is behind the egg. Dismissible every way a modal should be, because by
 * the time this is up the reward has already been collected.
 */
function Reveal({
  image,
  imageAlt,
  title,
  message,
  onClose,
}: {
  image: string
  imageAlt: string
  title: string
  message: string
  onClose: () => void
}) {
  useBodyScrollLock(true)

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4 animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="relative max-w-sm w-full bg-white rounded-2xl shadow-2xl p-6 text-center animate-in zoom-in-95 duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          onClick={onClose}
          aria-label="Close"
          className="absolute top-3 right-3 text-slate-400 hover:text-slate-600 p-1 rounded-full hover:bg-slate-100 transition-colors cursor-pointer"
        >
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
        <h3 className="text-xl font-display font-bold text-slate-900 mb-2">{title}</h3>
        <p className="text-sm text-slate-600 mb-4">{message}</p>
        <img
          src={image}
          alt={imageAlt}
          className="w-full h-auto rounded-lg shadow-sm border border-slate-200"
        />
      </div>
    </div>
  )
}

/**
 * The always-there version: a small egg in the bottom-right corner that opens
 * the reveal when clicked.
 *
 * Deliberately not labelled, not focusable and hidden from assistive tech. It
 * is decoration and holds nothing anyone needs, so a keyboard or screen-reader
 * user walking the page is never handed an unexplained button. The earned
 * version below makes the opposite call, because that one blocks the page.
 */
export function EasterEgg({
  image,
  imageAlt = 'Easter egg',
  title,
  message,
  triggerTitle = 'Surprise!',
}: {
  image: string
  imageAlt?: string
  title: string
  message: string
  triggerTitle?: string
}) {
  const [open, setOpen] = useState(false)

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        tabIndex={-1}
        aria-hidden="true"
        className="fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] right-4 w-8 h-10 hover:scale-110 hover:-rotate-12 transition-all cursor-pointer z-40 focus:outline-none"
        title={triggerTitle}
      >
        <EggMark className="w-full h-full drop-shadow-md text-bruin-800" />
      </button>

      {open && (
        <Reveal
          image={image}
          imageAlt={imageAlt}
          title={title}
          message={message}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

/**
 * The earned version: a full-screen gate that interrupts a reviewer once they
 * have put in the work, and will not go away until they click the egg.
 *
 * Mounted only when it should be showing — the caller decides that with
 * `shouldShowEarnedEgg`, and the caller owns the "already had it" flag, so a
 * reload does not hand out the same reward twice.
 *
 * Unlike the corner egg this is a real modal dialog and is announced as one.
 * It takes the whole screen, there is no way past it, and a screen-reader user
 * who is told nothing would simply be stuck. So: labelled, focus moved onto
 * the egg, and the egg is the only stop. The deliberate omissions are Escape
 * and a backdrop click, which is the entire point of it being a gate.
 */
export function EarnedEasterEgg({
  image,
  imageAlt = 'Easter egg',
  title,
  message,
  heading,
  subheading,
  completed,
  isOwnQueue,
  storageKey,
}: {
  image: string
  imageAlt?: string
  title: string
  message: string
  heading: string
  subheading: string
  /** Comparisons this reviewer has submitted so far. */
  completed: number
  /** False when an admin is looking at the whole pool rather than their own. */
  isOwnQueue: boolean
  /** Where "already collected" is remembered. See `eggSeenKey`. */
  storageKey: string
}) {
  const [seen, markSeen] = usePersistedLatch(storageKey)
  const [phase, setPhase] = useState<'gate' | 'reveal' | 'done'>('gate')
  const eggRef = useRef<HTMLButtonElement>(null)

  // The whole lifecycle lives here rather than in the caller's render
  // condition. Collecting sets the latch, which immediately makes the "should
  // this show" test false — so a caller that mounted this on that test alone
  // would tear the reward down on the very click that earned it.
  const gating = phase === 'gate' && shouldShowEarnedEgg({ completed, alreadySeen: seen, isOwnQueue })

  useBodyScrollLock(gating)

  // Put the keyboard on the egg, since it is the only way out of here.
  useEffect(() => {
    if (gating) eggRef.current?.focus()
  }, [gating])

  // Keep Tab on the egg. Without this the next stop is the comparison form
  // behind the gate, which is exactly what the gate exists to withhold.
  useEffect(() => {
    if (!gating) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Tab') {
        event.preventDefault()
        eggRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [gating])

  function collect() {
    markSeen()
    setPhase('reveal')
  }

  if (phase === 'reveal') {
    return (
      <Reveal
        image={image}
        imageAlt={imageAlt}
        title={title}
        message={message}
        onClose={() => setPhase('done')}
      />
    )
  }

  if (!gating) return null

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={heading}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-6 bg-slate-900/40 backdrop-blur-xs p-4 animate-in fade-in duration-300"
    >
      <div className="text-center">
        <h2 className="font-display text-2xl font-bold text-white drop-shadow-sm">{heading}</h2>
        <p className="mt-1 text-sm font-medium text-white/80">{subheading}</p>
      </div>

      <button
        ref={eggRef}
        onClick={collect}
        className="group relative cursor-pointer rounded-full focus:outline-none focus-visible:ring-4 focus-visible:ring-white/70"
        aria-label={subheading}
      >
        {/* A true circle, centred on the egg rather than inset from its box:
            `inset-0` plus `rounded-full` on a 32x40 button gives a stadium,
            which reads as a smudge behind the egg instead of a glow. The halo
            is also the only thing that moves, so the invitation registers
            without the egg itself jittering under the cursor. */}
        <span
          aria-hidden="true"
          className="absolute left-1/2 top-1/2 h-52 w-52 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/15 blur-xl animate-pulse"
        />
        <EggMark className="relative h-40 w-32 drop-shadow-2xl text-bruin-700 transition-transform duration-200 group-hover:scale-110 group-hover:-rotate-6" />
      </button>
    </div>
  )
}
