import { useState } from 'react'
import { useCycle } from '../context/CycleContext'
import { useAsync } from '../components/useAsync'
import { getDriveStatus } from '../lib/documents'
import { Button, Card, EmptyState, SectionHeading } from '../components/ui'
import { ImportApplicationsModal } from '../components/import/ImportApplicationsModal'

/**
 * Live check that the Google credential still works.
 *
 * Worth its own row on this page because the failure is invisible: the import
 * still succeeds, and only the linked files never arrive. Without this the
 * first symptom is a reviewer opening an empty resume.
 */
function DriveStatusRow() {
  const { data, loading, error, refetch } = useAsync(() => getDriveStatus(), [])

  const tone = loading
    ? 'text-slate-500'
    : data?.ok
      ? 'text-emerald-700'
      : 'text-danger'

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 p-3.5 border border-slate-200/80">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span
            className={`h-2.5 w-2.5 rounded-full ${
              loading ? 'bg-slate-400' : data?.ok ? 'bg-emerald-500' : 'bg-rose-500'
            }`}
          />
          <p className={`text-sm font-semibold ${tone}`}>
            {loading
              ? 'Checking Google connection…'
              : data?.ok
                ? 'Google Drive API Connected'
                : 'Google Drive Not Connected'}
          </p>
        </div>
        <p className="mt-1 text-xs text-slate-500">
          {loading
            ? 'Testing background service account access…'
            : data?.ok
              ? `Resumes and headshots linked in the spreadsheet are downloaded automatically${data.account ? ` via ${data.account}` : ''}.`
              : (data?.error ?? error ?? 'Resume and headshot background imports are currently halted.')}
        </p>
      </div>
      <Button variant="secondary" size="sm" onClick={refetch} disabled={loading}>
        Re-check
      </Button>
    </div>
  )
}

/**
 * Bring in applications collected outside the ATS. Applicants normally apply at
 * `/apply`; this is for a past cycle, or responses gathered some other way.
 */
export default function ImportApplications() {
  const { activeCycle } = useCycle()
  const [importModalOpen, setImportModalOpen] = useState(false)

  if (!activeCycle) {
    return (
      <Card className="p-6">
        <EmptyState title="No active cycle" hint="Activate a cycle first. Imports always go into the live cycle." />
      </Card>
    )
  }

  return (
    <div className="space-y-6">
      <SectionHeading title="Import Applications" subtitle={activeCycle.name} />

      <Card className="space-y-5 p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <p className="max-w-2xl text-sm text-slate-600">
            Applicants apply directly in the ATS. Use this only for applications collected elsewhere, such as a
            Google Sheet or a past cycle. Columns are matched automatically and linked files are copied from Drive.
          </p>
          <Button variant="primary" onClick={() => setImportModalOpen(true)}>
            Import CSV
          </Button>
        </div>
        <div className="grid grid-cols-1 gap-3 border-t border-slate-100 pt-3 text-xs text-slate-500 sm:grid-cols-3">
          <div><strong className="font-semibold text-slate-700">Required:</strong> name, email, major, graduation year, resume Drive links</div>
          <div><strong className="font-semibold text-slate-700">Documents:</strong> downloaded in the background from Drive</div>
          <div><strong className="font-semibold text-slate-700">Duplicates:</strong> skip or overwrite existing</div>
        </div>
        <DriveStatusRow />
      </Card>

      <ImportApplicationsModal
        isOpen={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        cycleId={activeCycle.id}
        cycleName={activeCycle.name}
      />
    </div>
  )
}
