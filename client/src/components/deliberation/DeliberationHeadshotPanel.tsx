import { useState } from 'react'
import type { DeliberationCandidate } from '../../api/deliberation'
import { Card } from '../ui'
import { XIcon } from '../icons'
import { HeadshotFallback, HeadshotImage } from '../Headshot'
import { HeadshotLightbox } from '../HeadshotLightbox'

const HEADSHOT_SIZE = 'aspect-[4/5] max-h-[40vh] w-full rounded-lg bg-slate-100 object-cover'

/**
 * The selected candidate's headshot, full size. Shares the right rail with the
 * numbers panel, so it sizes to its content and never grows past the rail.
 *
 * Clicking the photo opens the same lightbox the applicant drawer uses. The
 * lightbox tracks the *selected* candidate rather than the one it opened on:
 * it only swallows Escape and Tab, so the page's j/k/arrow walkthrough keys
 * still move the selection, and the enlarged photo follows. In a meeting that
 * turns it into a full-screen flip-through instead of a dead end.
 */
export function DeliberationHeadshotPanel({
  candidate,
  onClose,
  onImageError,
}: {
  candidate: DeliberationCandidate | null
  onClose?: () => void
  /** A signed headshot URL lives an hour; the page decides how to recover. */
  onImageError?: (appId: string) => void
}) {
  const [enlarged, setEnlarged] = useState(false)

  return (
    <Card className="flex shrink-0 flex-col overflow-hidden">
      {/* Panel Header */}
      <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50/70 px-3.5 py-2.5">
        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
          Candidate Headshot
        </div>
        {onClose && (
          <button
            onClick={onClose}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-200/60 hover:text-slate-700 cursor-pointer transition -mr-1"
            title="Close headshot panel"
            aria-label="Close headshot panel"
          >
            <XIcon className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div className="p-3">
        {candidate ? (
          <>
            {/* Always clickable: with no headshot the lightbox says so, as it does in the applicant drawer */}
            <button
              type="button"
              onClick={() => setEnlarged(true)}
              className="block w-full cursor-zoom-in rounded-lg transition hover:ring-2 hover:ring-bruin-300 hover:ring-offset-2 focus-visible:ring-2 focus-visible:ring-bruin-400 focus-visible:ring-offset-2 focus-visible:outline-none"
              title="View full size"
              aria-label={`View ${candidate.application.full_name}'s headshot full size`}
            >
              {/* Keyed so a failed image doesn't leave every later candidate on the fallback */}
              <HeadshotImage
                key={`${candidate.application.id}:${candidate.application.headshot_url ?? ''}`}
                url={candidate.application.headshot_url}
                name={candidate.application.full_name}
                onError={() => onImageError?.(candidate.application.id)}
                className={HEADSHOT_SIZE}
              />
            </button>
            <div className="mt-2.5">
              <div className="truncate text-sm font-semibold text-bruin-900">
                {candidate.application.full_name}
              </div>
              <div className="truncate text-[11px] text-slate-500">
                {[candidate.application.major, `Class of ${candidate.application.grad_year}`]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            </div>
          </>
        ) : (
          <HeadshotFallback label="No candidate selected" className={HEADSHOT_SIZE} />
        )}
      </div>

      {enlarged && candidate && (
        <HeadshotLightbox
          url={candidate.application.headshot_url}
          name={candidate.application.full_name}
          onClose={() => setEnlarged(false)}
          onError={() => onImageError?.(candidate.application.id)}
        />
      )}
    </Card>
  )
}
