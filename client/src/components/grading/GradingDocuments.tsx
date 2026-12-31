import { useState } from 'react'
import type { Application, DocumentSyncStatus } from '../../types'
import { resolveDocumentUrl } from '../../lib/documents'
import PdfViewer from '../PdfViewer'
import { Button, Card, Dialog } from '../ui'
import { ChevronIcon } from './GradingNav'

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
      <Button variant="secondary" onClick={() => setOpen(true)}>
        Preview resume
      </Button>

      {open && (
        <Dialog label={label} onClose={() => setOpen(false)} closeOnBackdrop className="max-w-6xl overflow-hidden">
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
        </Dialog>
      )}
    </>
  )
}

export function ResumeDocument({ app, isMember }: { app: Application; isMember: boolean }) {
  // The Worker already chose the one resume this grader may see.
  const { resume_url: previewUrl, resume_sync_status: syncStatus } = app

  if (isMember) {
    return (
      <Card className="overflow-hidden">
        <PdfFrame previewUrl={previewUrl} className="h-[60vh] md:h-[80vh]" syncStatus={syncStatus} />
      </Card>
    )
  }

  return (
    <Card className="min-h-128">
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

/** The applicant's resume, chosen by the Worker as the one this grader may see. */
export function ResumeButton({ app }: { app: Application }) {
  return (
    <PdfPreview
      previewUrl={app.resume_url}
      label={app.resume_is_name_blocked ? 'Name-blocked resume' : 'Applicant resume'}
      syncStatus={app.resume_sync_status}
    />
  )
}

/** What they wrote on their application, closed until a grader wants it. */
export function WrittenAnswers({ app }: { app: Application }) {
  const [open, setOpen] = useState(false)
  return (
    <Card className="px-7 py-2">
      <button
        type="button"
        onClick={() => setOpen((was) => !was)}
        aria-expanded={open}
        className="flex min-h-12 w-full cursor-pointer items-center gap-2 text-left text-base font-medium text-slate-900"
      >
        <span className={`transition-transform ${open ? 'rotate-90' : ''}`}>
          <ChevronIcon dir="right" />
        </span>
        Written answers ({app.responses.length})
      </button>
      {open && (
        <ul className="divide-y divide-slate-100 pb-3">
          {app.responses.map((response) => (
            <li key={response.prompt_id} className="py-3.5">
              <p className="text-base font-semibold text-slate-900">{response.prompt}</p>
              <p className="mt-1 text-base whitespace-pre-wrap text-slate-700">{response.answer}</p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

/** Resume and written answers together, for the group sheet's Background panel. */
export function InterviewContext({ app }: { app: Application }) {
  return (
    <div className="space-y-4">
      <ResumeButton app={app} />
      <WrittenAnswers app={app} />
    </div>
  )
}
