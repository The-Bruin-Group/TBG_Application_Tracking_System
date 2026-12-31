import { useState } from 'react'
import PdfViewer from '../PdfViewer'
import { Button, Drawer } from '../ui'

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
  title = 'Resume',
}: {
  candidateName: string
  onOpen: () => Promise<string | null>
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
      <Button variant="secondary" size="sm" onClick={open} disabled={state.phase === 'loading'}>
        {state.phase === 'loading' ? 'Opening…' : state.phase === 'error' ? 'Try again' : `Open ${title.toLowerCase()}`}
      </Button>
      {state.phase === 'error' && (
        <p role="alert" className="w-full text-sm text-danger-fg">
          Could not load this resume. Try again, or open it from the grading screen.
        </p>
      )}

      {state.phase === 'open' && (
        <Drawer
          label={`${title}, ${candidateName}`}
          onClose={() => setState({ phase: 'closed' })}
          className="max-w-2xl"
        >
          <div className="flex items-center justify-between gap-4 px-7 pt-6 pb-4">
            <div>
              <h3 className="text-xl font-semibold text-slate-900">{title}</h3>
              <p className="text-sm text-slate-600">{candidateName}</p>
            </div>
            <Button variant="ghost" size="sm" className="-mr-3" onClick={() => setState({ phase: 'closed' })}>
              Close
            </Button>
          </div>
          {/* `min-h-0 flex-1` + the viewer's own `overflow-y-auto` is what makes a
              letter-size page scrollable inside the panel; without the floor a
              flex child refuses to shrink and the foot of the page is unreachable. */}
          <PdfViewer
            url={state.url}
            title={`${title}, ${candidateName}`}
            className="min-h-0 flex-1 rounded-none border-0"
            minHeight=""
            maxHeight="max-h-full"
          />
        </Drawer>
      )}
    </>
  )
}
