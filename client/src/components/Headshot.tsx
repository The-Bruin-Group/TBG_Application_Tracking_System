import { useState } from 'react'
import { PersonIcon } from './icons'

/**
 * A candidate headshot at display size, with the two states every caller needs:
 * nothing on file, and a signed URL that failed (usually expired after an hour).
 *
 * Key it on the URL. The failed flag is per image, and a new URL — another
 * candidate, or a refetch that re-signed this one — deserves a fresh attempt.
 */
export function HeadshotImage({
  url,
  name,
  onError,
  className,
}: {
  url?: string
  name: string
  onError?: () => void
  /** Sizes both the image and its fallback, so swapping them never shifts layout. */
  className: string
}) {
  const [failed, setFailed] = useState(false)

  // No URL means no headshot uploaded, or one still importing and not yet signed.
  if (!url) return <HeadshotFallback label="No headshot on file" className={className} />
  if (failed) {
    return (
      <HeadshotFallback
        label="Headshot unavailable"
        hint="The link may have expired."
        className={className}
      />
    )
  }

  return (
    <img
      src={url}
      alt={`Headshot of ${name}`}
      onError={() => {
        setFailed(true)
        onError?.()
      }}
      className={className}
    />
  )
}

export function HeadshotFallback({
  label,
  hint,
  className,
}: {
  label: string
  hint?: string
  className: string
}) {
  return (
    <div
      className={`flex flex-col items-center justify-center gap-1.5 border border-dashed border-slate-200 bg-slate-50 text-center ${className}`}
    >
      <PersonIcon className="h-8 w-8 text-slate-300" />
      <span className="text-xs font-medium text-slate-500">{label}</span>
      {hint && <span className="px-4 text-[10px] text-slate-400">{hint}</span>}
    </div>
  )
}
