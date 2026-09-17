import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { HeadshotImage } from './Headshot'
import { XIcon } from './icons'

/**
 * Full-size headshot over whatever opened it — in practice the applicant
 * drawer, which is itself a modal. Portalled to <body> so no ancestor's
 * overflow or transform can clip a fixed overlay.
 *
 * Keys are caught on window in the capture phase and stopped there. The Drawer
 * listens on window too (Escape closes it, Tab is trapped inside it), and
 * without this one Escape would close both layers at once.
 */
export function HeadshotLightbox({
  url,
  name,
  onClose,
  onError,
}: {
  url?: string
  name: string
  onClose: () => void
  onError?: () => void
}) {
  const closeRef = useRef<HTMLButtonElement>(null)

  // Focus the close button on open; hand focus back to the opener on close.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    closeRef.current?.focus()
    return () => previous?.focus?.()
  }, [])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      } else if (event.key === 'Tab') {
        // The close button is the only stop; keep focus from reaching the drawer behind.
        event.stopPropagation()
        event.preventDefault()
        closeRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onClose])

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${name} headshot`}
      className="fixed inset-0 z-[60] flex items-center justify-center p-4"
    >
      <button
        type="button"
        className="absolute inset-0 cursor-zoom-out bg-slate-950/80 backdrop-blur-xs"
        onClick={onClose}
        aria-label="Close headshot"
        tabIndex={-1}
      />

      <figure className="relative flex max-w-[90vw] flex-col items-center gap-3">
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          className="absolute -top-2 -right-2 z-10 rounded-full bg-white p-1.5 text-slate-600 shadow-lg transition hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
          aria-label="Close headshot"
        >
          <XIcon className="h-4 w-4" />
        </button>

        <HeadshotImage
          key={url ?? ''}
          url={url}
          name={name}
          onError={onError}
          className={
            url
              ? 'max-h-[80vh] max-w-[90vw] min-h-48 min-w-40 rounded-xl bg-slate-100 object-contain shadow-2xl'
              : // Nothing on file: a photo-shaped card, so the message has room and reads as a placeholder
                'aspect-[4/5] w-64 max-w-[80vw] rounded-xl shadow-2xl'
          }
        />
        <figcaption className="text-sm font-semibold text-white">{name}</figcaption>
      </figure>
    </div>,
    document.body,
  )
}
