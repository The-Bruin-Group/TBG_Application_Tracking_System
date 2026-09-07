import { useState } from 'react'
import type { Application, DocumentSyncStatus } from '../../types'
import { resolveDocumentUrl } from '../../lib/documents'
import PdfViewer from '../PdfViewer'
import { Card } from '../ui'
import { ChevronIcon } from './GradingNav'

/**
 * Which document a reviewer sees, and its import state, together — they have to
 * be chosen by the same rule or the viewer reports the wrong one's status.
 */
function reviewerDocument(app: Application, isMember: boolean) {
  if (isMember) {
    return {
      url: app.name_blocked_resume_url ?? app.resume_url,
      syncStatus: app.name_blocked_resume_sync_status ?? app.resume_sync_status,
    }
  }
  return { url: app.resume_url, syncStatus: app.resume_sync_status }
}

export function PdfFrame({
  previewUrl,
  className = '',
  syncStatus,
}: {
  previewUrl: string
  className?: string
  syncStatus?: DocumentSyncStatus
}) {
  return (
    <PdfViewer
      url={previewUrl}
      title="Candidate Resume"
      className={className}
      minHeight="min-h-[30rem]"
      maxHeight="max-h-[80vh]"
      syncStatus={syncStatus}
    />
  )
}

export function PdfPreview({
  previewUrl,
  label,
  syncStatus,
}: {
  previewUrl: string
  label: string
  syncStatus?: DocumentSyncStatus
}) {
  const [open, setOpen] = useState(false)
  const resolvedUrl = resolveDocumentUrl(previewUrl)

  if (!resolvedUrl) {
    return null
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-lg bg-bruin-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-bruin-700"
      >
        Preview resume
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 p-4">
          <div className="relative w-full max-w-6xl overflow-hidden rounded-3xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Resume</h3>
                <p className="text-xs text-slate-500">{label}</p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-md px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100"
              >
                Close
              </button>
            </div>
            <PdfFrame previewUrl={previewUrl} className="h-[80vh]" syncStatus={syncStatus} />
          </div>
        </div>
      )}
    </>
  )
}

export function ResumeDocument({ app, isMember }: { app: Application; isMember: boolean }) {
  const { url: previewUrl, syncStatus } = reviewerDocument(app, isMember)

  if (isMember) {
    return (
      <Card className="overflow-hidden max-h-[60vh] overflow-y-auto md:max-h-none">
        <PdfFrame previewUrl={previewUrl} className="h-[80vh]" syncStatus={syncStatus} />
      </Card>
    )
  }

  return (
    <Card className="min-h-128 max-h-[60vh] overflow-y-auto md:max-h-none">
      <div className="flex items-center justify-between border-b border-slate-200 px-6 py-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">Resume</h3>
          <p className="text-xs text-slate-500">Applicant resume document.</p>
        </div>
        <PdfPreview previewUrl={previewUrl} label="Applicant resume" syncStatus={syncStatus} />
      </div>

      <div className="space-y-6 px-8 py-7">
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 text-sm text-slate-700">
          Click &quot;Preview resume&quot; above to view the applicant&apos;s full resume.
        </div>
      </div>
    </Card>
  )
}

export function InterviewContext({ app, isMember }: { app: Application; isMember: boolean }) {
  const { url: previewUrl, syncStatus } = reviewerDocument(app, isMember)
  const [showResponses, setShowResponses] = useState(false)

  return (
    <Card className="max-h-[60vh] overflow-y-auto md:max-h-none">
      <div className="flex items-center justify-between border-b border-slate-200 px-6 py-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            Candidate Background · Reference
          </h3>
          <p className="text-xs text-slate-500">Open resume and written responses during evaluation.</p>
        </div>
        <PdfPreview
          previewUrl={previewUrl}
          label={isMember ? 'Name-blocked resume' : 'Applicant resume'}
          syncStatus={syncStatus}
        />
      </div>

      <div className="space-y-4 px-6 py-5">
        <div>
          <button
            type="button"
            onClick={() => setShowResponses((open) => !open)}
            aria-expanded={showResponses}
            className="flex w-full items-center justify-between rounded-lg border border-slate-300 px-4 py-2.5 text-left text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <span>
              Written application answers
              <span className="ml-1.5 text-slate-400">({app.responses.length})</span>
            </span>
            <span className={`transition-transform ${showResponses ? 'rotate-90' : ''}`}>
              <ChevronIcon dir="right" />
            </span>
          </button>

          {showResponses && (
            <ul className="mt-4 space-y-3">
              {app.responses.map((response) => (
                <li key={response.prompt_id} className="rounded-lg bg-slate-50 p-3">
                  <p className="text-xs font-semibold text-slate-700">{response.prompt}</p>
                  <p className="mt-1 text-sm leading-relaxed text-slate-600 whitespace-pre-wrap">
                    {response.answer}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Card>
  )
}
