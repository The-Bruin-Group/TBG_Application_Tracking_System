import { useState, useRef, useEffect } from 'react'
import { Document, Page, pdfjs } from 'react-pdf'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import 'react-pdf/dist/Page/TextLayer.css'
import { resolveDocumentUrl } from '../lib/documents'

// Configure worker for Vite bundling
pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString()

export interface PdfViewerProps {
  url?: string | null
  title?: string
  className?: string
  minHeight?: string
  maxHeight?: string
  onLoadSuccess?: (numPages: number) => void
}

export default function PdfViewer({
  url,
  title = 'Resume',
  className = '',
  minHeight = 'min-h-[28rem]',
  maxHeight = 'max-h-[38rem]',
  onLoadSuccess,
}: PdfViewerProps) {
  const [numPages, setNumPages] = useState<number>(0)
  const [pageNumber, setPageNumber] = useState<number>(1)
  const [scale, setScale] = useState<number>(1.0)
  const [containerWidth, setContainerWidth] = useState<number | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  const resolvedUrl = resolveDocumentUrl(url)
  const isGoogleDrive = resolvedUrl?.includes('drive.google.com')

  // Reset state when resolved document URL changes
  useEffect(() => {
    setPageNumber(1)
    setNumPages(0)
    setLoadError(null)
    setScale(1.0)
  }, [resolvedUrl])

  // Measure container width for responsive scaling
  useEffect(() => {
    if (!containerRef.current) return
    const el = containerRef.current

    const updateWidth = () => {
      const width = el.getBoundingClientRect().width
      if (width > 0) {
        setContainerWidth(width)
      }
    }

    updateWidth()
    const observer = new ResizeObserver(updateWidth)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  function onDocumentLoadSuccess({ numPages }: { numPages: number }) {
    setNumPages(numPages)
    setPageNumber(1)
    setLoadError(null)
    onLoadSuccess?.(numPages)
  }

  function onDocumentLoadError(error: Error) {
    console.error('Failed to load PDF document:', error)
    setLoadError(error.message || 'Unable to render PDF document.')
  }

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

  if (isGoogleDrive) {
    return (
      <div
        className={`flex flex-col items-center justify-center gap-3 rounded-lg border border-slate-200 bg-slate-50 p-8 text-center text-sm text-slate-600 ${minHeight} ${className}`}
        aria-label={`${title} hosted on Google Drive`}
      >
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-bruin-50 text-bruin-600">
          <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
            />
          </svg>
        </div>
        <div>
          <p className="font-semibold text-slate-800">Hosted on Google Drive</p>
          <p className="mt-0.5 text-xs text-slate-500">
            Click below to open and view the resume directly on Google Drive.
          </p>
        </div>
        <a
          href={resolvedUrl}
          target="_blank"
          rel="noreferrer"
          className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-bruin-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-bruin-700"
        >
          Open in Google Drive ↗
        </a>
      </div>
    )
  }

  return (
    <div
      ref={containerRef}
      className={`relative flex flex-col items-center overflow-auto rounded-lg border border-slate-200 bg-slate-100/90 ${minHeight} ${maxHeight} ${className}`}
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
          >
            ←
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
          >
            →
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

      {loadError ? (
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center text-sm text-slate-500">
          <p className="font-semibold text-slate-700">Unable to preview document</p>
          <p className="mt-1 text-xs text-slate-400">{loadError}</p>
          <a
            href={resolvedUrl}
            target="_blank"
            rel="noreferrer"
            className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-bruin-600 hover:underline"
          >
            Open in new tab ↗
          </a>
        </div>
      ) : (
        <div className="w-full flex-1 flex justify-center p-2 sm:p-4">
          <Document
            file={resolvedUrl}
            onLoadSuccess={onDocumentLoadSuccess}
            onLoadError={onDocumentLoadError}
            loading={
              <div className="flex h-96 w-full items-center justify-center text-sm text-slate-400">
                <div className="flex flex-col items-center gap-2">
                  <div className="h-6 w-6 animate-spin rounded-full border-2 border-bruin-600 border-t-transparent" />
                  <span>Loading PDF…</span>
                </div>
              </div>
            }
            className="flex flex-col items-center shadow-sm"
          >
            {containerWidth && (
              <Page
                pageNumber={pageNumber}
                width={Math.max(200, (containerWidth - 32) * scale)}
                className="bg-white shadow-md rounded-sm overflow-hidden"
                renderAnnotationLayer={false}
                renderTextLayer={true}
              />
            )}
          </Document>
        </div>
      )}
    </div>
  )
}
