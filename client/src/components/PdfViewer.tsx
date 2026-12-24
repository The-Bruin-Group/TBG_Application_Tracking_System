import { useState, useRef, useEffect } from 'react'
import { resolveDocumentUrl } from '../lib/documents'
import { ChevronLeftIcon, ChevronRightIcon, ExternalLinkIcon } from './icons'

// We will dynamically import pdfjs-dist to avoid bundling it in the main chunk
type PDFDocumentProxy = import('pdfjs-dist').PDFDocumentProxy;
type RenderTask = import('pdfjs-dist').RenderTask;

export interface PdfViewerProps {
  url?: string | null
  title?: string
  className?: string
  minHeight?: string
  maxHeight?: string
  onLoadSuccess?: (numPages: number) => void
  /**
   * Import state of the underlying document row. Files from a spreadsheet import are fetched
   * out of Drive asynchronously, so a document can legitimately exist with no
   * bytes behind it yet — without this the viewer reports "not uploaded", which
   * is wrong and sends reviewers chasing applicants who did nothing wrong.
   */
  syncStatus?: 'pending' | 'ready' | 'failed' | null
}

export default function PdfViewer({
  url,
  title = 'Resume',
  className = '',
  minHeight = 'min-h-[28rem]',
  maxHeight = '',
  onLoadSuccess,
  syncStatus,
}: PdfViewerProps) {
  const [numPages, setNumPages] = useState<number>(0)
  const [pageNumber, setPageNumber] = useState<number>(1)
  const [scale, setScale] = useState<number>(1.0)
  const [loading, setLoading] = useState<boolean>(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  const containerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const pdfDocRef = useRef<PDFDocumentProxy | null>(null)
  const renderTaskRef = useRef<RenderTask | null>(null)

  const resolvedUrl = resolveDocumentUrl(url)
  // Bytes are not there yet (or never will be); there is nothing for pdf.js to
  // fetch and the states below explain why instead of guessing.
  const unavailable = syncStatus === 'pending' || syncStatus === 'failed'

  // 1. Load the PDF Document
  useEffect(() => {
    if (!resolvedUrl || unavailable) {
      setLoading(false)
      setNumPages(0)
      setPageNumber(1)
      setLoadError(null)
      return
    }

    let isMounted = true
    let loadingTask: any = null
    setLoading(true)
    setLoadError(null)
    setPageNumber(1)

    async function loadPdf() {
      try {
        const [pdfjsLib, { default: pdfWorker }] = await Promise.all([
          import('pdfjs-dist'),
          import('pdfjs-dist/build/pdf.worker.min.mjs?url')
        ])

        if (!isMounted) return
        pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker

        loadingTask = pdfjsLib.getDocument({ url: resolvedUrl! })
        const pdf = await loadingTask.promise

        if (!isMounted) return
        pdfDocRef.current = pdf
        setNumPages(pdf.numPages)
        setLoading(false)
        onLoadSuccess?.(pdf.numPages)
      } catch (err: any) {
        if (!isMounted) return
        console.error('Failed to load PDF document:', err)
        setLoadError(err.message || 'Unable to load PDF document.')
        setLoading(false)
      }
    }

    loadPdf()

    return () => {
      isMounted = false
      if (loadingTask) loadingTask.destroy()
      pdfDocRef.current = null
    }
  }, [resolvedUrl, unavailable, onLoadSuccess])

  // 2. Render the active page onto the HTML5 Canvas
  useEffect(() => {
    const pdf = pdfDocRef.current
    const canvas = canvasRef.current
    const container = containerRef.current
    if (!pdf || !canvas || !container || loading) return

    // Cancel any in-flight page render task
    if (renderTaskRef.current) {
      renderTaskRef.current.cancel()
      renderTaskRef.current = null
    }

    let isCancelled = false

    pdf.getPage(pageNumber).then((page) => {
      if (isCancelled) return

      const containerWidth = container.clientWidth || 600
      const unscaledViewport = page.getViewport({ scale: 1.0 })

      // Calculate fit-to-width ratio with user zoom scale
      const fitScale = ((containerWidth - 32) / unscaledViewport.width) * scale
      const dpr = window.devicePixelRatio || 1
      const viewport = page.getViewport({ scale: fitScale * dpr })

      canvas.width = viewport.width
      canvas.height = viewport.height
      canvas.style.width = `${viewport.width / dpr}px`
      canvas.style.height = `${viewport.height / dpr}px`

      const ctx = canvas.getContext('2d')
      if (!ctx) return

      const renderContext = {
        canvas,
        canvasContext: ctx,
        viewport,
      }

      const task = page.render(renderContext)
      renderTaskRef.current = task

      task.promise
        .catch((err) => {
          if (err?.name !== 'RenderingCancelledException') {
            console.error('PDF Page render error:', err)
          }
        })
        .finally(() => {
          if (renderTaskRef.current === task) {
            renderTaskRef.current = null
          }
        })
    })

    return () => {
      isCancelled = true
      if (renderTaskRef.current) {
        renderTaskRef.current.cancel()
        renderTaskRef.current = null
      }
    }
  }, [pageNumber, scale, numPages, loading])

  if (!resolvedUrl) {
    return (
      <div
        className={`flex items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50 p-8 text-center text-sm text-slate-400 ${minHeight} ${className}`}
        aria-label={`${title} not uploaded`}
      >
        No resume uploaded for this applicant.
      </div>
    )
  }

  if (unavailable) {
    const failed = syncStatus === 'failed'
    return (
      <div
        className={`flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed ${
          failed ? 'border-danger/30 bg-danger-bg/60' : 'border-slate-200 bg-slate-50'
        } p-8 text-center text-sm ${minHeight} ${className}`}
        aria-label={`${title} ${failed ? 'could not be imported' : 'still importing'}`}
      >
        <div
          className={`flex h-12 w-12 items-center justify-center rounded-full ${
            failed ? 'bg-danger-bg text-danger' : 'bg-bruin-50 text-bruin-600'
          }`}
        >
          <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d={
                failed
                  ? 'M12 9v2m0 4h.01M5 19h14a2 2 0 001.84-2.75L13.74 4a2 2 0 00-3.48 0L3.16 16.25A2 2 0 005 19z'
                  : 'M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z'
              }
            />
          </svg>
        </div>
        <div>
          <p className="font-semibold text-slate-800">
            {failed ? 'Could not import this document' : 'Still importing'}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            {failed
              ? 'An admin can see the reason on the Import Applications page.'
              : 'The file is being copied across from Google Drive. Check back shortly.'}
          </p>
        </div>
      </div>
    )
  }

  return (
    <div
      ref={containerRef}
      className={`relative flex flex-col items-center rounded-lg border border-slate-200 bg-slate-100/90 ${
        maxHeight ? `overflow-y-auto ${maxHeight}` : ''
      } overflow-x-auto ${minHeight} ${className}`}
      aria-label={title}
    >
      {/* Floating control bar for multi-page or zooming */}
      {numPages > 1 && (
        <div className="sticky top-2 z-10 my-2 flex items-center gap-2 rounded-full border border-slate-200/90 bg-white/95 px-3 py-1 text-xs font-medium text-slate-700 shadow-md backdrop-blur">
          <button
            type="button"
            onClick={() => setPageNumber((p) => Math.max(1, p - 1))}
            disabled={pageNumber <= 1}
            className="rounded p-1 hover:bg-slate-100 disabled:opacity-30"
            title="Previous page"
            aria-label="Previous page"
          >
            <ChevronLeftIcon />
          </button>
          <span>
            {pageNumber} / {numPages}
          </span>
          <button
            type="button"
            onClick={() => setPageNumber((p) => Math.min(numPages, p + 1))}
            disabled={pageNumber >= numPages}
            className="rounded p-1 hover:bg-slate-100 disabled:opacity-30"
            title="Next page"
            aria-label="Next page"
          >
            <ChevronRightIcon />
          </button>
          <div className="h-3 w-px bg-slate-300 mx-1" />
          <button
            type="button"
            onClick={() => setScale((s) => Math.max(0.7, s - 0.1))}
            className="rounded p-1 hover:bg-slate-100"
            title="Zoom out"
          >
            −
          </button>
          <span className="text-[11px] text-slate-500">{Math.round(scale * 100)}%</span>
          <button
            type="button"
            onClick={() => setScale((s) => Math.min(1.8, s + 0.1))}
            className="rounded p-1 hover:bg-slate-100"
            title="Zoom in"
          >
            +
          </button>
        </div>
      )}

      {loading && (
        <div className="flex h-96 w-full items-center justify-center text-sm text-slate-400">
          <div className="flex flex-col items-center gap-2">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-bruin-600 border-t-transparent" />
            <span>Loading PDF…</span>
          </div>
        </div>
      )}

      {loadError && (
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center text-sm text-slate-500">
          <p className="font-semibold text-slate-700">Unable to preview document</p>
          <p className="mt-1 text-xs text-slate-400">{loadError}</p>
          <a
            href={resolvedUrl}
            target="_blank"
            rel="noreferrer"
            className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-bruin-600 hover:underline"
          >
            Open in new tab
            <ExternalLinkIcon />
          </a>
        </div>
      )}

      <div
        className={`w-full flex-1 flex justify-center p-2 sm:p-4 ${
          loading || loadError ? 'hidden' : ''
        }`}
      >
        <canvas
          ref={canvasRef}
          className="bg-white shadow-md rounded-sm overflow-hidden max-w-full"
        />
      </div>
    </div>
  )
}
