import type { DeliberationCandidate } from '../../api/deliberation'
import { Card } from '../ui'
import { XIcon } from '../icons'
import { HeadshotFallback, HeadshotImage } from '../Headshot'

const HEADSHOT_SIZE = 'aspect-[4/5] max-h-[40vh] w-full rounded-lg bg-slate-100 object-cover'

/**
 * The selected candidate's headshot, full size. Shares the right rail with the
 * numbers panel, so it sizes to its content and never grows past the rail.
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
            {/* Keyed so a failed image doesn't leave every later candidate on the fallback */}
            <HeadshotImage
              key={`${candidate.application.id}:${candidate.application.headshot_url ?? ''}`}
              url={candidate.application.headshot_url}
              name={candidate.application.full_name}
              onError={() => onImageError?.(candidate.application.id)}
              className={HEADSHOT_SIZE}
            />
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
    </Card>
  )
}
