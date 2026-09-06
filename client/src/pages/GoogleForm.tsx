import { useState } from 'react'
import { useCycle } from '../context/CycleContext'
import { useAsync } from '../components/useAsync'
import { getWebhookConfig, rotateWebhookSecret, getDriveStatus } from '../api/webhook'
import { Button, Card, SectionHeading, Spinner, EmptyState } from '../components/ui'
import { CheckIcon, ClipboardIcon } from '../components/icons'
import { ImportApplicationsModal } from '../components/google-form/ImportApplicationsModal'

const WEBHOOK_PATH = '/api/webhooks/google-form'

/**
 * The Apps Script the admin pastes into their Form. The URL is safe to embed,
 * but the secret is NOT — the script reads it from a Script Property instead, so
 * the pasted code carries no credential and the secret lives only in the Form's
 * project settings.
 */
function appsScript(webhookUrl: string): string {
  return `// Bruin Group ATS — Google Form sync
// Paste into your Form's Apps Script (Extensions -> Apps Script), then add an
// installable trigger: onFormSubmit, source "From form", event "On form submit".
//
// The secret is NOT stored in this code. Add it as a Script Property named
// WEBHOOK_SECRET (Project Settings -> Script Properties) — see the setup steps.

const WEBHOOK_URL = '${webhookUrl}';

function onFormSubmit(e) {
  const secret = PropertiesService.getScriptProperties().getProperty('WEBHOOK_SECRET');
  if (!secret) {
    throw new Error('Missing WEBHOOK_SECRET Script Property — see the ATS Google Form page.');
  }

  const payload = {};
  e.response.getItemResponses().forEach(function (item) {
    const question = item.getItem();
    const title = question.getTitle();
    const answer = item.getResponse();

    if (question.getType() === FormApp.ItemType.FILE_UPLOAD) {
      // A File upload question answers with an array of Drive file IDs. Send the
      // first under a 'file:' prefix so the ATS can tell a Drive file it can
      // download from a link somebody pasted into a text question.
      if (answer && answer.length > 0) {
        payload['file:' + title] = answer[0];
      }
      return;
    }

    // Checkbox and grid questions answer with arrays too. Flatten them — the
    // ATS matches on text and ignores anything that is not a string, so an
    // array would be dropped silently.
    payload[title] = Array.isArray(answer) ? answer.join(', ') : answer;
  });

  UrlFetchApp.fetch(WEBHOOK_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-webhook-secret': secret },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });
}`
}

/** A small copy-to-clipboard button that briefly confirms. */
function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <Button
      variant="secondary"
      size="sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        } catch {
          /* clipboard blocked — the value is on screen to copy manually */
        }
      }}
    >
      {copied ? <CheckIcon className="h-3.5 w-3.5" /> : <ClipboardIcon className="h-3.5 w-3.5" />}
      {copied ? 'Copied' : label}
    </Button>
  )
}

/**
 * Live check that the Google credential still works.
 *
 * Worth its own row on this page because the failure is invisible: nothing on
 * the form breaks, submissions keep arriving, and only the file imports stop.
 * Without this the first symptom is a reviewer opening an empty resume.
 */
function DriveStatusRow() {
  const { data, loading, error, refetch } = useAsync(() => getDriveStatus(), [])

  const tone = loading
    ? 'text-slate-500'
    : data?.ok
      ? 'text-emerald-700'
      : 'text-danger'

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-slate-50 px-3 py-2.5 ring-1 ring-inset ring-slate-200">
      <div className="min-w-0">
        <p className={`text-sm font-medium ${tone}`}>
          {loading
            ? 'Checking Google connection…'
            : data?.ok
              ? 'Google connected'
              : 'Google not connected'}
        </p>
        <p className="mt-0.5 truncate text-xs text-slate-500">
          {loading
            ? ' '
            : data?.ok
              ? `Uploaded files are being imported${data.account ? ` as ${data.account}` : ''}.`
              : (data?.error ?? error ?? 'Resume and headshot imports are stopped.')}
        </p>
      </div>
      <Button variant="secondary" size="sm" onClick={refetch} disabled={loading}>
        Re-check
      </Button>
    </div>
  )
}

export default function GoogleForm() {
  const { activeCycle } = useCycle()
  const cycleId = activeCycle?.id
  const {
    data: config,
    loading,
    error,
    refetch,
  } = useAsync(() => (cycleId ? getWebhookConfig(cycleId) : Promise.reject(new Error('no cycle'))), [cycleId])

  const [revealed, setRevealed] = useState(false)
  const [rotating, setRotating] = useState(false)
  const [rotateError, setRotateError] = useState<string | null>(null)
  const [importModalOpen, setImportModalOpen] = useState(false)

  const webhookUrl = `${window.location.origin}${WEBHOOK_PATH}`

  if (!activeCycle) {
    return (
      <Card className="p-6">
        <EmptyState
          title="No active cycle"
          hint="Activate a cycle first — form submissions always sync into the live cycle."
        />
      </Card>
    )
  }

  if (loading) {
    return (
      <Card className="p-6">
        <Spinner label="Loading sync settings" />
      </Card>
    )
  }

  if (error || !config) {
    return (
      <Card className="p-6">
        <EmptyState title="Couldn't load sync settings" hint={error ?? undefined} />
      </Card>
    )
  }

  async function rotate() {
    if (!cycleId) return
    if (
      !window.confirm(
        'Generate a new secret? The current one stops working immediately — you must update the Apps Script with the new value or submissions will be rejected.',
      )
    )
      return
    setRotating(true)
    setRotateError(null)
    try {
      await rotateWebhookSecret(cycleId)
      setRevealed(true)
      refetch()
    } catch (e) {
      setRotateError(e instanceof Error ? e.message : 'Could not rotate the secret.')
    } finally {
      setRotating(false)
    }
  }

  const secret = config.webhook_secret
  const maskedSecret = revealed ? secret : '•'.repeat(32)

  return (
    <div className="space-y-6">
      <SectionHeading
        title="Google Form Sync"
        subtitle={`Applications submitted through your Google Form flow straight into ${config.cycle_name}.`}
        action={
          <Button variant="primary" onClick={() => setImportModalOpen(true)}>
            Import CSV Applications
          </Button>
        }
      />

      {/* Manual Spreadsheet Import (CSV) Card */}
      <Card className="p-6 space-y-4 border border-indigo-100 bg-gradient-to-br from-white via-indigo-50/20 to-white shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-100 text-indigo-800">
              Bulk Spreadsheet Ingestion
            </div>
            <h3 className="font-display text-lg font-semibold text-slate-900">
              Manual Spreadsheet Import (CSV)
            </h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              Export recruitment responses directly from Google Sheets or historical forms and import them in bulk. Includes automatic column matching, Google Drive document synchronization for resumes, and duplicate conflict handling.
            </p>
          </div>
          <Button variant="primary" onClick={() => setImportModalOpen(true)}>
            Import CSV Applications
          </Button>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2 text-xs text-slate-500 border-t border-slate-100">
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0" />
            <span><strong>Mandatory:</strong> Resume & Blind Resume Drive links</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-blue-500 shrink-0" />
            <span><strong>Auto-Sync:</strong> Enqueued to DOC_SYNC pipeline</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-amber-500 shrink-0" />
            <span><strong>Conflicts:</strong> Skip or overwrite existing candidates</span>
          </div>
        </div>
      </Card>

      {/* Connection details */}
      <Card className="p-6 space-y-5">
        <h3 className="font-display text-lg font-semibold text-slate-900">Connection details</h3>

        <div className="space-y-1.5">
          <label className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Webhook URL
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <code className="flex-1 min-w-0 truncate rounded-lg bg-slate-50 px-3 py-2 font-mono text-sm text-slate-800 ring-1 ring-inset ring-slate-200">
              {webhookUrl}
            </code>
            <CopyButton text={webhookUrl} />
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Webhook secret
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <code className="flex-1 min-w-0 truncate rounded-lg bg-slate-50 px-3 py-2 font-mono text-sm text-slate-800 ring-1 ring-inset ring-slate-200">
              {maskedSecret}
            </code>
            <Button variant="secondary" size="sm" onClick={() => setRevealed((v) => !v)}>
              {revealed ? 'Hide' : 'Reveal'}
            </Button>
            <CopyButton text={secret} />
            <Button variant="secondary" size="sm" onClick={rotate} disabled={rotating}>
              {rotating ? 'Rotating…' : 'Rotate'}
            </Button>
          </div>
          <p className="text-xs text-slate-500">
            Treat this like a password. Rotating it immediately invalidates the old value, so update
            the Apps Script afterward.
          </p>
          {rotateError && <p className="text-xs text-danger">{rotateError}</p>}
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Google connection
          </label>
          <DriveStatusRow />
        </div>
      </Card>

      {/* Form question setup */}
      <Card className="p-6 space-y-4">
        <h3 className="font-display text-lg font-semibold text-slate-900">Form question setup</h3>
        <p className="text-sm text-slate-700">
          The three document questions must be <strong>File upload</strong> questions — not
          short-answer link fields. Set each one up exactly like this:
        </p>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[34rem] border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <th className="py-2 pr-4">Question</th>
                <th className="py-2 pr-4">File types</th>
                <th className="py-2 pr-4">Max files</th>
                <th className="py-2">Max size</th>
              </tr>
            </thead>
            <tbody className="text-slate-700">
              {[
                ['Resume', 'PDF only', '1', '10 MB'],
                ['Name-blocked resume', 'PDF only', '1', '10 MB'],
                ['Headshot', 'JPG or PNG', '1', '10 MB'],
              ].map(([question, types, count, size]) => (
                <tr key={question} className="border-b border-slate-100 last:border-0">
                  <td className="py-2 pr-4 font-medium text-slate-800">{question}</td>
                  <td className="py-2 pr-4">{types}</td>
                  <td className="py-2 pr-4">{count}</td>
                  <td className="py-2">{size}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <ul className="list-disc space-y-2 pl-5 text-sm text-slate-700 marker:text-slate-400">
          <li>
            The <strong>10 MB</strong> cap is deliberately the same as the storage limit on our side.
            Raising it here without raising it there means the form accepts a file that then fails to
            import.
          </li>
          <li>
            Headshots must be <strong>JPG or PNG</strong>. Photos taken on an iPhone are HEIC by
            default and will not import — restrict the question to images, and add a note asking
            applicants to convert if they hit trouble.
          </li>
          <li>
            Question titles are matched by keyword, so each title must contain the word{' '}
            <code>resume</code>, <code>blind</code> / <code>redacted</code>, or <code>headshot</code>{' '}
            / <code>photo</code> respectively.
          </li>
          <li>
            Uploaded files are copied across in the background, so a resume can take a few minutes to
            appear after a submission. Reviewers see “Still importing” until it lands, never a blank
            page.
          </li>
        </ul>
      </Card>

      {/* Setup steps */}
      <Card className="p-6 space-y-4">
        <h3 className="font-display text-lg font-semibold text-slate-900">Setup</h3>
        <ol className="list-decimal space-y-3 pl-5 text-sm text-slate-700 marker:font-semibold marker:text-slate-400">
          <li>
            Open your Google Form, then go to <strong>Extensions → Apps Script</strong>.
          </li>
          <li>
            Delete any placeholder code, paste the script below, and <strong>Save</strong>. The
            webhook URL is already filled in; the secret is read from a Script Property (next step),
            so it never lives in the code.
          </li>
          <li>
            Open <strong>Project Settings</strong> (the gear icon) →{' '}
            <strong>Script Properties</strong> → <strong>Add script property</strong>. Set the name
            to <code>WEBHOOK_SECRET</code> and paste the secret above as its value, then{' '}
            <strong>Save</strong>. Update this property whenever you rotate the secret.
          </li>
          <li>
            In the Apps Script sidebar open <strong>Triggers</strong> (the clock icon) →{' '}
            <strong>Add Trigger</strong>. Choose function <code>onFormSubmit</code>, event source{' '}
            <strong>From form</strong>, event type <strong>On form submit</strong>, then authorize
            when prompted.
          </li>
          <li>
            Make sure the Form asks for an <strong>email</strong> and a 9-digit{' '}
            <strong>UCLA ID (UID)</strong> — both are required, and fields are matched by keyword, so
            question titles like “UCLA ID”, “GPA”, or “Major” map automatically.
          </li>
          <li>
            Set up the three document questions as <strong>File upload</strong> questions using the
            settings in “Form question setup” below. This part matters: a link-paste question sends
            us a URL we may not be able to read, and the wrong file type fails on import rather than
            at the form.
          </li>
          <li>Submit a test response and confirm the applicant appears on the Applicants page.</li>
        </ol>
      </Card>

      {/* Apps Script */}
      <Card className="p-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-display text-lg font-semibold text-slate-900">Apps Script</h3>
          <CopyButton text={appsScript(webhookUrl)} label="Copy script" />
        </div>
        <p className="text-xs text-slate-500">
          The script reads the secret from a Script Property, so it contains no credential — safe to
          copy, share, or store.
        </p>
        <pre className="overflow-x-auto rounded-xl bg-slate-900 p-4 text-xs leading-relaxed text-slate-100">
          <code>{appsScript(webhookUrl)}</code>
        </pre>
      </Card>

      {cycleId && (
        <ImportApplicationsModal
          isOpen={importModalOpen}
          onClose={() => setImportModalOpen(false)}
          cycleId={cycleId}
          cycleName={config.cycle_name}
        />
      )}
    </div>
  )
}
