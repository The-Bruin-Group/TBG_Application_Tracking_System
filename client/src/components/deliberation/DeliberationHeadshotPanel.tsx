import { useState } from 'react'
import type { DeliberationCandidate } from '../../api/deliberation'
import { Card } from '../ui'
import { SearchIcon } from '../icons'
import { HeadshotFallback, HeadshotImage } from '../Headshot'
import { HeadshotLightbox } from '../HeadshotLightbox'

const HEADSHOT_SIZE = 'aspect-[4/5] max-h-[40vh] w-full rounded-xl bg-slate-100 object-cover'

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
  onImageError,
}: {
  candidate: DeliberationCandidate | null
  /** A signed headshot URL lives an hour; the page decides how to recover. */
  onImageError?: (appId: string) => void
}) {
  const [enlarged, setEnlarged] = useState(false)

  return (
    <Card className="shrink-0 p-3">
      {candidate ? (
        // Always clickable: with no headshot the lightbox says so, as it does in the applicant drawer
        <button
          type="button"
          onClick={() => setEnlarged(true)}
          className="relative block w-full cursor-zoom-in rounded-xl"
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
          <span aria-hidden className="absolute right-2.5 bottom-2.5 flex h-9 w-9 items-center justify-center rounded-full bg-card text-bruin-700">
            <SearchIcon />
          </span>
        </button>
      ) : (
        <HeadshotFallback label="No one selected" className={HEADSHOT_SIZE} />
      )}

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
