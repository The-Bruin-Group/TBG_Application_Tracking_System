import { useState } from 'react'
import PdfViewer from '../PdfViewer'
import { Drawer, Spinner } from '../ui'

/**
 * Whether the dossier offers a resume at all.
 *
 * Deliberation only reads resumes during the Application round: from Coffee
 * Chat on, the room is deliberating on what members saw in person, and the
 * lower dossier panel is the word cloud and member notes rather than the
 * written application. Pure so the gate is testable without a DOM.
 */
export function showsResume(stage: string, resumeUrl: string | null | undefined): boolean {
  return stage === 'application' && !!resumeUrl
}

type ViewerState =
  | { phase: 'closed' }
  | { phase: 'loading' }
  | { phase: 'open'; url: string }
  | { phase: 'error' }

/**
 * The Application-round resume, opened on demand in a slide-over.
 *
 * On demand for two reasons. Rendering it inline would make pdf.js fetch and
 * rasterise a PDF for every candidate the admin arrows past during a
 * walkthrough, and the dossier column is already a long scroll of scores,
 * reviewer cards and essays — the resume belongs beside it, not buried in it.
 *
 * `onOpen` hands back a URL that is good to load *now*. Signed Storage URLs
 * expire an hour after the Worker mints them and the dossier detail is cached
 * for as long as the meeting runs, so the page refreshes a stale one before
 * the viewer ever sees it — see Deliberation.tsx.
 */
export function DeliberationResumePanel({
  candidateName,
  onOpen,
  caption = 'The PDF reviewers scored against.',
  title = 'Resume',
}: {
  candidateName: string
  onOpen: () => Promise<string | null>
  /** The line under "Resume"; the drawer uses it outside the Application round. */
  caption?: string
  /** Which resume, where both are offered. */
  title?: string
}) {
  const [state, setState] = useState<ViewerState>({ phase: 'closed' })

  async function open() {
    setState({ phase: 'loading' })
    try {
      const url = await onOpen()
      setState(url ? { phase: 'open', url } : { phase: 'error' })
    } catch {
      setState({ phase: 'error' })
    }
  }

  return (
    <>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-card p-4">
        <div>
          <h4 className="text-xs font-semibold text-slate-700">{title}</h4>
          <p className="mt-0.5 text-xs text-slate-500">
            {state.phase === 'error'
              ? 'Could not load this resume. Try again, or open it from the grading screen.'
              : caption}
          </p>
        </div>
        <button
          type="button"
          onClick={open}
          disabled={state.phase === 'loading'}
          className="rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-on-primary hover:bg-primary-hover disabled:opacity-60"
        >
          {state.phase === 'loading'
            ? 'Opening…'
            : state.phase === 'error'
              ? 'Retry'
              : `View ${title.toLowerCase()}`}
        </button>
      </div>

      {state.phase === 'loading' && (
        <div className="mt-2">
          <Spinner label="Preparing resume" />
        </div>
      )}

      {state.phase === 'open' && (
        <Drawer
          label={`${title} — ${candidateName}`}
          onClose={() => setState({ phase: 'closed' })}
          className="max-w-2xl"
        >
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900">{title}</h3>
              <p className="text-xs text-slate-500">{candidateName}</p>
            </div>
            <button
              type="button"
              onClick={() => setState({ phase: 'closed' })}
              className="rounded-md px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100"
            >
              Close
            </button>
          </div>
          {/* `min-h-0 flex-1` + the viewer's own `overflow-y-auto` is what makes a
              letter-size page scrollable inside the panel; without the floor a
              flex child refuses to shrink and the foot of the page is unreachable. */}
          <PdfViewer
            url={state.url}
            title={`${title} — ${candidateName}`}
            className="min-h-0 flex-1 rounded-none border-0"
            minHeight=""
            maxHeight="max-h-full"
          />
        </Drawer>
      )}
    </>
  )
}
