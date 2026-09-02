import { useState } from 'react'
import { useCycle } from '../context/CycleContext'
import { useAsync } from '../components/useAsync'
import { getWebhookConfig, rotateWebhookSecret } from '../api/webhook'
import { Button, Card, SectionHeading, Spinner, EmptyState } from '../components/ui'
import { CheckIcon, ClipboardIcon } from '../components/icons'

const WEBHOOK_PATH = '/api/webhooks/google-form'

/** The Apps Script the admin pastes into their Form, with URL + secret filled in. */
function appsScript(webhookUrl: string, secret: string): string {
  return `// Bruin Group ATS — Google Form sync
// Paste into your Form's Apps Script (Extensions -> Apps Script), then add an
// installable trigger: onFormSubmit, source "From form", event "On form submit".

const WEBHOOK_URL = '${webhookUrl}';
const WEBHOOK_SECRET = '${secret}';

function onFormSubmit(e) {
  const payload = {};
  e.response.getItemResponses().forEach(function (item) {
    payload[item.getItem().getTitle()] = item.getResponse();
  });

  UrlFetchApp.fetch(WEBHOOK_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-webhook-secret': WEBHOOK_SECRET },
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
        title="Google Form sync"
        subtitle={`Applications submitted through your Google Form flow straight into ${config.cycle_name}.`}
      />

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
      </Card>

      {/* Setup steps */}
      <Card className="p-6 space-y-4">
        <h3 className="font-display text-lg font-semibold text-slate-900">Setup</h3>
        <ol className="list-decimal space-y-3 pl-5 text-sm text-slate-700 marker:font-semibold marker:text-slate-400">
          <li>
            Open your Google Form, then go to <strong>Extensions → Apps Script</strong>.
          </li>
          <li>
            Delete any placeholder code, paste the script below, and <strong>Save</strong>. The URL
            and secret are already filled in for you.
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
          <li>Submit a test response and confirm the applicant appears on the Applicants page.</li>
        </ol>
      </Card>

      {/* Apps Script */}
      <Card className="p-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-display text-lg font-semibold text-slate-900">Apps Script</h3>
          <CopyButton text={appsScript(webhookUrl, secret)} label="Copy script" />
        </div>
        {!revealed && (
          <p className="text-xs text-slate-500">
            The copied script contains the live secret even while it’s hidden above.
          </p>
        )}
        <pre className="overflow-x-auto rounded-xl bg-slate-900 p-4 text-xs leading-relaxed text-slate-100">
          <code>{appsScript(webhookUrl, revealed ? secret : '••••••••••••••••••••••••••••••••')}</code>
        </pre>
      </Card>
    </div>
  )
}
